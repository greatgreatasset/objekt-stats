// Local burst protection only. Do not write caller identifiers or query strings
// to D1, R2 or logs. Shared enforcement depends on the network configuration.
const requests = new Map<string, { start: number; count: number }>();
export function walletLimit(request: Request, now = Date.now()) {
  const client = request.headers.get("CF-Connecting-IP");
  if (!client) return null;
  const path = new URL(request.url).pathname;
  const key = client + "|" + path;
  const max = path.endsWith("/lookup")
    ? 12
    : path.endsWith("/resolve-tokens")
      ? 240
      : 60;
  let window = requests.get(key);
  if (!window || now - window.start >= 60_000) {
    if (requests.size >= 4096) requests.delete(requests.keys().next().value!);
    window = { start: now, count: 0 };
    requests.set(key, window);
  }
  if (++window.count <= max) return null;
  return Response.json(
    { error: "Wallet request limit reached. Retry in a minute." },
    {
      status: 429,
      headers: {
        "Retry-After": String(
          Math.max(1, Math.ceil((window.start + 60_000 - now) / 1000)),
        ),
      },
    },
  );
}

export async function walletBody(
  request: Request,
): Promise<Record<string, unknown> | Response> {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  )
    return Response.json({ error: "Use application/json." }, { status: 415 });
  const bad = () =>
    Response.json({ error: "Expected a JSON object." }, { status: 400 });
  const large = () =>
    Response.json({ error: "Wallet request too large." }, { status: 413 });
  if (!request.body) return bad();
  const bytes = new Uint8Array(2048);
  if (Number(request.headers.get("content-length")) > bytes.length)
    return large();
  const reader = request.body.getReader();
  try {
    let used = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (used + value.length > bytes.length) {
        await reader.cancel();
        return large();
      }
      bytes.set(value, used);
      used += value.length;
    }
    const data = JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)));
    return data && typeof data === "object" && !Array.isArray(data)
      ? data
      : bad();
  } catch {
    return bad();
  } finally {
    reader.releaseLock();
  }
}
