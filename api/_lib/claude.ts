// Logboek voor de Claude-aanroepen (alleen op de server: api/scan.ts, api/nutrition.ts en api/pdf.ts).
import Anthropic from "@anthropic-ai/sdk";

/** Logs one line per Claude call: model, tokens per price class, seconds and how it ended. Passes the answer on unchanged. */
export async function logged(step: string, call: Promise<Anthropic.Message>): Promise<Anthropic.Message> {
  const start = Date.now();
  const seconds = () => ((Date.now() - start) / 1000).toFixed(1);
  try {
    const r = await call;
    const u = r.usage;
    console.log(
      `Claude, ${step}: ${r.model}, ${u.input_tokens} in, ${u.cache_creation_input_tokens ?? 0} naar cache, ` +
        `${u.cache_read_input_tokens ?? 0} uit cache, ${u.output_tokens} uit, ${seconds()} s, ${r.stop_reason}`,
    );
    return r;
  } catch (e) {
    const timedOut = e instanceof Anthropic.APIConnectionTimeoutError || e instanceof Anthropic.APIUserAbortError;
    console.error(`Claude, ${step}: ${timedOut ? "time-out" : "mislukt"} na ${seconds()} s`);
    throw e;
  }
}
