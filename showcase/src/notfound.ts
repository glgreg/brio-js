import "./styles/base.css";
import "./styles/landing.css";
import { mountChrome } from "./chrome";
import { capySVG } from "./mascot";
import { byId } from "./dom";

mountChrome("home");
byId("notfound-capy").innerHTML = capySVG({ pose: "sleep" });
