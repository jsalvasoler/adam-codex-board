import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({name:"joans-taskboard", version:"0.3.1"}, {}, {autoResize:false});
app.ontoolresult = () => {};
await app.connect();
