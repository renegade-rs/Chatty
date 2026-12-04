// The whole backend: one address, /api/chat. GET lists the chats, POST asks the model.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import pkg from "@/package.json";

function setting(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`The setting ${name} is missing`);
  return value;
}

type Message = { role: string; content: string; name?: string };

// One table: a row is one chat with all its messages.
let pool: Pool | undefined;
async function db(sql: string, values: unknown[] = []) {
  pool ??= new Pool({ connectionString: setting("DATABASE_URL") });
  await pool.query("CREATE TABLE IF NOT EXISTS chats (id SERIAL PRIMARY KEY, title TEXT NOT NULL, messages JSONB NOT NULL)");
  return (await pool.query(sql, values)).rows;
}

// The models of the provider. They are asked for once and then kept. The model from the settings comes first: it is the standard one.
// If the provider does not answer, the settings model is the only choice, and the next visit asks again.
let models: Promise<string[]> | undefined;
function listModels() {
  models ??= (async () => {
    const response = await fetch(`${setting("LLM_BASE_URL")}/models`, { headers: { Authorization: `Bearer ${setting("LLM_API_KEY")}` } });
    if (!response.ok) throw new Error(`The provider listed no models: status ${response.status}`);
    const { data } = await response.json();
    return [...new Set([setting("LLM_MODEL"), ...data.map((m: { id: string }) => m.id)])];
  })().catch(() => {
    models = undefined;
    return [setting("LLM_MODEL")];
  });
  return models;
}

async function askModel(messages: Message[], model: string) {
  const prompt = readFileSync(path.join(process.cwd(), "prompt.md"), "utf8");
  const response = await fetch(`${setting("LLM_BASE_URL")}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${setting("LLM_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      reasoning_effort: "none", // answer right away: a small model on a laptop thinks for a minute
      messages: [{ role: "system", content: prompt }, ...messages.map(({ role, name, content }) => ({ role, content: name ? `${name}: ${content}` : content }))],
    }),
  });
  if (!response.ok) throw new Error(`The model answered with status ${response.status}: ${await response.text()}`);
  return (await response.json()).choices[0].message.content;
}

// Checks the access code, does the work, and writes one log line. Errors go back to the page as plain text.
async function handle(request: Request, work: () => Promise<object>) {
  const started = Date.now();
  let response;
  try {
    response = request.headers.get("X-Access-Code") === setting("ACCESS_CODE")
      ? Response.json(await work())
      : new Response("Wrong access code", { status: 401 });
  } catch (error) {
    response = new Response((error as Error).message, { status: 500 });
  }
  console.log(`${new Date().toISOString()} ${request.method} /api/chat status=${response.status} duration_ms=${Date.now() - started}`);
  return response;
}

export function GET(request: Request) {
  return handle(request, async () => ({
    version: pkg.version,
    models: await listModels(), // what the drop-down on the page shows
    chats: await db("SELECT * FROM chats ORDER BY id DESC"),
  }));
}

// Gets {"id": 2 or null, "name": "...", "message": "...", "model": "..."} and answers with the saved chat.
// A model that the provider does not list is replaced by the standard one.
export function POST(request: Request) {
  return handle(request, async () => {
    const { id, name, message, model } = await request.json();
    const known = await listModels();
    const chosen = known.includes(model) ? model : setting("LLM_MODEL");
    const before: Message[] = id ? (await db("SELECT messages FROM chats WHERE id = $1", [id]))[0].messages : [];
    const question = { role: "user", name, content: message };
    const answer = { role: "assistant", content: await askModel([...before, question], chosen) };
    const added = JSON.stringify([question, answer]);
    const [chat] = id
      ? await db("UPDATE chats SET messages = messages || $2::jsonb WHERE id = $1 RETURNING *", [id, added])
      : await db("INSERT INTO chats (title, messages) VALUES ($1, $2) RETURNING *", [message.slice(0, 60), added]);
    return chat;
  });
}

// Gets {"id": 2, "title": "..."} and renames the chat. Like the first question, the title is cut to 60 characters.
export function PATCH(request: Request) {
  return handle(request, async () => {
    const { id, title } = await request.json();
    const clean = String(title ?? "").trim().slice(0, 60);
    if (!clean) throw new Error("The title is empty");
    const [chat] = await db("UPDATE chats SET title = $2 WHERE id = $1 RETURNING *", [id, clean]);
    if (!chat) throw new Error(`There is no chat with the id ${id}`);
    return chat;
  });
}

// Gets {"id": 2} and deletes the chat with all its messages.
export function DELETE(request: Request) {
  return handle(request, async () => {
    const { id } = await request.json();
    await db("DELETE FROM chats WHERE id = $1", [id]);
    return { deleted: id };
  });
}
