import type { Page } from "./guard.ts";
import { protectCurrentSite } from "./sites.ts";

protectCurrentSite(unsafeWindow as Page);
