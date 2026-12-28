/** Reads the newest app release from a container registry such as GHCR. */
import { createHash } from "node:crypto";

export const RELEASE_LABEL = "draftroom.release";
const MAX_LAYER_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export function parseImage(ref) {
  const match = /^([^/]+)\/(([^/:]+)\/[^:]+)(?::([\w.-]+))?$/.exec(String(ref ?? "").toLowerCase());
  if (!match) throw new Error(`Not an image address: ${ref}`);
  return { host: match[1], repository: match[2], owner: match[3], tag: match[4] ?? "latest" };
}

export function createRegistry({ image, token }) {
  const { host, repository, owner, tag } = parseImage(image);
  const scheme = /^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https";
  let bearer = null;

  const get = (url, headers) =>
    fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error) => {
      throw new Error(`Could not reach ${host}: ${error.cause?.code ?? error.message}`);
    });

  async function signIn(challenge) {
    const field = (name) => new RegExp(`${name}="([^"]*)"`).exec(challenge ?? "")?.[1];
    const realm = field("realm");
    // The token must only ever go to the registry itself.
    if (!realm || new URL(realm).host !== host) throw new Error(`${host} asked for an unknown sign-in.`);
    const url = new URL(realm);
    url.searchParams.set("scope", `repository:${repository}:pull`);
    if (field("service")) url.searchParams.set("service", field("service"));
    const response = await get(url, {
      Authorization: `Basic ${Buffer.from(`${owner}:${token}`).toString("base64")}`,
    });
    if (!response.ok) throw refused();
    bearer = (await response.json()).token;
  }

  const refused = () =>
    new Error(`${host} refused GHCR_TOKEN. It must be valid and have the read:packages permission.`);

  async function request(kind, reference) {
    const url = `${scheme}://${host}/v2/${repository}/${kind}/${reference}`;
    const send = () =>
      get(url, { Accept: ACCEPT, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) });
    let response = await send();
    if (response.status === 401) {
      await signIn(response.headers.get("www-authenticate"));
      response = await send();
    }
    if (response.status === 401 || response.status === 403) throw refused();
    if (response.status === 404) throw new Error(`${host}/${repository}:${tag} was not found.`);
    if (!response.ok) throw new Error(`${host} answered ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
  }

  async function blob({ digest, size }) {
    if (!(size <= MAX_LAYER_BYTES)) throw new Error("The download is larger than expected.");
    const body = await request("blobs", digest);
    if (`sha256:${createHash("sha256").update(body).digest("hex")}` !== digest) {
      throw new Error("The download was damaged. Try again.");
    }
    return body;
  }

  return {
    /** The newest release's info, and the layer that holds its app files. */
    async latest() {
      let manifest = JSON.parse(await request("manifests", tag));
      if (manifest.manifests) {
        // The app files are the same on every platform, so any real one will do.
        const entry = manifest.manifests.find((item) => item.platform?.os === "linux");
        if (!entry) throw new Error("The published image has no Linux version.");
        manifest = JSON.parse(await request("manifests", entry.digest));
      }
      const config = JSON.parse(await blob(manifest.config));
      const label = config.config?.Labels?.[RELEASE_LABEL];
      if (!label) throw new Error("The published image has no release info.");
      return { release: JSON.parse(label), layer: manifest.layers.at(-1) };
    },
    download: blob,
  };
}
