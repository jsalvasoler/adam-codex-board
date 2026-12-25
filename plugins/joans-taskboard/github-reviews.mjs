import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute=promisify(execFile);
const fields=`fragment Review on PullRequest {
  id number title url updatedAt state isDraft repository { id nameWithOwner } author { login }
  reviewRequests(first:100) { pageInfo { hasNextPage } nodes { requestedReviewer { ... on User { login } } } }
  reviews(author:$login,last:1,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]) {
    nodes { id submittedAt }
  }
  timelineItems(last:100,itemTypes:[REVIEW_REQUESTED_EVENT,REVIEW_REQUEST_REMOVED_EVENT]) {
    nodes {
      __typename
      ... on ReviewRequestedEvent { id createdAt requestedReviewer { ... on User { login } } }
      ... on ReviewRequestRemovedEvent { id createdAt requestedReviewer { ... on User { login } } }
    }
  }
}`;

async function query(query,variables={}) {
  let response;
  try {
    const request=execute("gh",["api","graphql","--hostname","github.com","--input","-"],{
      env:{...process.env,PATH:(process.env.PATH||"")+":/opt/homebrew/bin:/usr/local/bin",GH_PROMPT_DISABLED:"1"},
      maxBuffer:16*1024*1024,timeout:30000,
    });
    request.child.stdin.on("error",()=>{});
    request.child.stdin.end(JSON.stringify({query,variables}));
    response=await request;
  } catch (error) {
    if (error.code==="ENOENT") throw new Error("Install GitHub CLI (gh) on this Mac.");
    if (/rate limit/i.test(error.stderr)) throw new Error("GitHub rate limit reached. Try again later.");
    // gh exits nonzero for partial GraphQL failures. Only accept errors scoped
    // to individual known IDs, and check the returned account again below.
    if (!variables.ids || !error.stdout?.trim()) throw new Error("GitHub unavailable. Check your connection, repository access and gh auth status.");
    response=error;
  }
  return reviewResponse(response.stdout,variables.ids,Boolean(response instanceof Error));
}

export function reviewResponse(body,ids,failed=false) {
  let parsed;
  try { parsed=JSON.parse(body); } catch { throw new Error("Invalid GitHub response."); }
  const {data,errors}=parsed ?? {};
  if (!data?.viewer?.login || (failed && !errors?.length)) throw new Error("Incomplete GitHub response.");
  for (const error of errors ?? []) {
    const [field,index]=error.path ?? [];
    if (!ids || !Array.isArray(data.nodes) || field!=="nodes" || !Number.isInteger(index) ||
        index<0 || index>=ids.length || !["NOT_FOUND","FORBIDDEN"].includes(error.type))
      throw new Error("Incomplete GitHub response. Retry after checking access.");
    data.nodes[index]=null;
  }
  return data;
}

export function parseReview(pr,login) {
  if (!pr?.repository?.id || !pr.repository.nameWithOwner || !pr.id || !pr.updatedAt || !pr.url ||
      !Number.isSafeInteger(pr.number) || !["OPEN","MERGED","CLOSED"].includes(pr.state) ||
      !Array.isArray(pr.reviewRequests?.nodes) ||
      pr.reviewRequests.pageInfo.hasNextPage || !pr.timelineItems?.nodes || !pr.reviews?.nodes)
    throw new Error("Incomplete pull request data. Sync stopped.");
  const mine=item=>item?.requestedReviewer?.login===login;
  const requested=pr.reviewRequests.nodes.some(mine);
  const event=pr.timelineItems.nodes.findLast(mine);
  const review=pr.reviews.nodes.at(-1);
  const submitted=review?.submittedAt && (!event || review.submittedAt>=event.createdAt);
  const status=pr.state==="MERGED"?"Merged":pr.state==="CLOSED"?"Closed":
    requested ? (pr.isDraft?"Draft":"Ready") : submitted?"Reviewed":"Request removed";
  return {id:pr.id,key:pr.repository.id+"#"+pr.number,repo:pr.repository.nameWithOwner,number:pr.number,
    url:pr.url,title:pr.title,author:pr.author?.login||"unknown",updated:pr.updatedAt,status,
    requested:requested && pr.state==="OPEN",event:requested && event?.__typename==="ReviewRequestedEvent"?event.id:null};
}

export async function fetchReviews({repos,login:expected,records},run=query) {
  const {viewer:{login}}=await run("query { viewer { login } }");
  if (!login) throw new Error("Missing GitHub account.");
  if (expected && login!==expected) throw new Error("GitHub account changed. Switch back to @"+expected+" to sync.");
  const result=new Map();
  const unavailable=[];
  const scope=repo=>!repos.length || repos.includes(repo.toLowerCase());
  const check=data=>{
    if (data.viewer.login!==login) throw new Error("GitHub account changed during sync.");
  };
  const filter=["is:open is:pr user-review-requested:@me",...repos.map(repo=>"repo:"+repo)].join(" ");
  let cursor=null;
  do {
    const data=await run(`query($login:String!,$filter:String!,$cursor:String) {
      viewer { login }
      search(type:ISSUE,query:$filter,first:25,after:$cursor) {
        issueCount pageInfo { hasNextPage endCursor } nodes { ...Review }
      }
    } `+fields,{login,filter,cursor});
    check(data);
    const {nodes,pageInfo,issueCount}=data.search;
    if (!Array.isArray(nodes) || typeof pageInfo?.hasNextPage !== "boolean") throw new Error("Incomplete GitHub search response.");
    if (issueCount>1000 || (pageInfo.hasNextPage && (!pageInfo.endCursor || cursor===pageInfo.endCursor)))
      throw new Error("Too many results. Narrow the repository list.");
    for (const node of nodes) {
      const row=parseReview(node,login);
      if (row.requested && scope(row.repo)) result.set(row.key,row);
    }
    cursor=pageInfo.hasNextPage?pageInfo.endCursor:null;
  } while (cursor);
  // Search omissions are never evidence of completion. Read known PRs directly.
  const known=Object.values(records).filter(r=>scope(r.repo) && !r.dismissed && !result.has(r.key) &&
    r.status!=="Merged" && r.status!=="Closed");
  for (let i=0;i<known.length;i+=25) {
    const ids=known.slice(i,i+25).map(r=>r.id);
    const data=await run(`query($login:String!,$ids:[ID!]!) { viewer { login } nodes(ids:$ids) { ...Review } } `+fields,{login,ids});
    check(data);
    if (!Array.isArray(data.nodes) || data.nodes.length!==ids.length) throw new Error("Incomplete GitHub response.");
    for (const [offset,node] of data.nodes.entries()) {
      if (node===null) { unavailable.push(ids[offset]); continue; }
      if (!node?.id || node.id!==ids[offset]) throw new Error("Unexpected GitHub review identity.");
      const row=parseReview(node,login);
      if (scope(row.repo)) result.set(row.key,row);
    }
  }
  return {login,rows:[...result.values()],unavailable};
}
