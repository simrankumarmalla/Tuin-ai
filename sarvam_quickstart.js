require("./backend/env");
const { SarvamAIClient } = require("sarvamai");

const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
if (!apiKey) {
  console.error("Missing SARVAM_API_KEY in .env");
  process.exit(1);
}

const client = new SarvamAIClient({ apiSubscriptionKey: apiKey });

async function main() {
  const response = await client.chat.completions({
    model: "sarvam-105b-conversations",
    messages: [{ role: "user", content: "Hello! Reply in one short friendly sentence." }],
  });
  console.log(response.choices?.[0]?.message?.content || JSON.stringify(response));
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
