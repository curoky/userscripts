import {
  installPlyrSeekTimeOverride,
  observePlyrReadyEvents,
  patchExistingPlyrInstances,
} from "./plyr-seek-time.js";

installPlyrSeekTimeOverride();
observePlyrReadyEvents();
patchExistingPlyrInstances();
