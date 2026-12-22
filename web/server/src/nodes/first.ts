// The first nodes come from the config file (`node`, `web_proxy`), once. From then on the database counts, and admins
// change nodes in the app.

import type { Config } from "../config.ts";
import type { Models } from "../models.ts";
import { placeOf } from "./address.ts";
import type { NodeStore } from "./store.ts";

export function bringFirstNodes(config: Config, store: NodeStore, models: Models) {
  if (store.begun) {
    if (config.firstNodes) console.log("nodes: taken from the database; `node` and `web_proxy` in the config file are ignored (they only count on the first start)");
    return;
  }
  if (!config.firstNodes) {
    console.log("nodes: there is none yet; an admin adds them in the settings");
    return;
  }
  const { node, webProxy } = config.firstNodes();
  const proxies = new Map(webProxy.map((p) => [placeOf(p.url), p]));
  if (node) {
    const web = proxies.get(placeOf(node.url));
    proxies.delete(placeOf(node.url));
    const added = store.add({ name: "", address: node.url, web: !!web, keys: { inference: node.key, admin: node.adminKey, web: web?.key } });
    store.note(null, { id: added.id, name: new URL(added.address).hostname }, "Added from the config file");
    if (node.model) models.choose(node.model);
  }
  for (const p of proxies.values()) {
    // Only for web access, as before: without an inference key it gets no replies.
    const added = store.add({ name: "", address: p.url, web: true, keys: { web: p.key } });
    store.note(null, { id: added.id, name: new URL(added.address).hostname }, "Added from the config file, for web access");
  }
  if (node || webProxy.length) console.log(`nodes: ${(node ? 1 : 0) + proxies.size} taken from the config file into the database; from now on only the database counts`);
}
