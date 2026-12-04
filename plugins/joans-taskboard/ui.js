import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({name:"joans-taskboard", version:"0.4.0"}, {}, {autoResize:false});
app.ontoolresult = () => {};
await app.connect();
