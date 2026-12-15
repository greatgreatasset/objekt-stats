import { encodeErc1155BalanceOfCall } from "@objekt-stats/stats";

export async function fetchComoBalance(
  rpcUrl: string,
  contract: string,
  address: string,
  tokenId: number,
): Promise<number | null> {
  try {
    const value = await jsonRpc<string>(rpcUrl, "eth_call", [
      { to: contract, data: encodeErc1155BalanceOfCall(address, tokenId) },
      "latest",
    ], 6_000, 1);
    return /^0x[0-9a-f]+$/i.test(value) ? Number(BigInt(value)) : null;
  } catch {
    return null;
  }
}

export async function jsonRpc<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutMs = 15_000,
  maxAttempts = 2,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        throw new Error(`RPC HTTP ${res.status} on ${method}`);
      }
      const json = (await res.json()) as {
        result?: T;
        error?: { code: number; message: string; data?: unknown };
      };
      if (json.error) {
        const extra =
          typeof json.error.data === "string" ? ` ${json.error.data}` : "";
        const errMsg = `RPC ${method} error ${json.error.code}: ${json.error.message}${extra}`;
        // Do not waste retry attempts on deterministic range-limit errors (-32602)
        if (json.error.code === -32602) {
          throw new Error(errMsg);
        }
        throw new Error(errMsg);
      }
      return json.result as T;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("error -32602") || msg.includes("more than")) {
        throw err;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
