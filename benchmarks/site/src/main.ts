import { start } from "./app";
import { runFrame } from "./frame";
import { preview } from "./preview";

const params = new URLSearchParams(location.search);
if (params.get("frame") === "run") void runFrame(params);
else if (params.has("preview")) void preview(params);
else start();
