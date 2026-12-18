import { start } from "./app";
import { preview } from "./preview";

const params = new URLSearchParams(location.search);
if (params.has("preview")) void preview(params);
else start();
