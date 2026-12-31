// Único punto que habla con los proveedores. Las claves viven en variables de entorno.
const P = {
  openai: { key: 'OPENAI_API_KEY', model: () => process.env.OPENAI_MODEL,
    req: (m, k, s, p) => ['https://api.openai.com/v1/chat/completions', { authorization: 'Bearer ' + k },
      { model: m, max_completion_tokens: 3000, messages: [{ role: 'system', content: s }, { role: 'user', content: p }] }],
    out: d => [d.choices?.[0]?.message?.content, d.usage?.prompt_tokens, d.usage?.completion_tokens] },
  anthropic: { key: 'ANTHROPIC_API_KEY', model: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-6',
    req: (m, k, s, p) => ['https://api.anthropic.com/v1/messages', { 'x-api-key': k, 'anthropic-version': '2023-06-01' },
      { model: m, max_tokens: 3000, system: s, messages: [{ role: 'user', content: p }] }],
    out: d => [d.content?.filter(c => c.type === 'text').map(c => c.text).join(''), d.usage?.input_tokens, d.usage?.output_tokens] },
  google: { key: 'GEMINI_API_KEY', model: () => process.env.GEMINI_MODEL,
    req: (m, k, s, p) => [`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, { 'x-goog-api-key': k },
      { systemInstruction: { parts: [{ text: s }] }, contents: [{ role: 'user', parts: [{ text: p }] }], generationConfig: { maxOutputTokens: 3000 } }],
    out: d => [d.candidates?.[0]?.content?.parts?.map(x => x.text || '').join(''), d.usageMetadata?.promptTokenCount, d.usageMetadata?.candidatesTokenCount] },
};
const hits = []; // límite básico por instancia; el límite de gasto real se pone en cada proveedor

module.exports = async (req, res) => {
  const fail = (code, error) => res.status(code).json({ error });
  if (req.method !== 'POST') return fail(405, 'Método no permitido');
  const code = process.env.ACCESS_CODE;
  if (!code) return fail(503, 'Falta ACCESS_CODE en el servidor');
  if (req.headers['x-access-code'] !== code) return fail(401, 'Código de acceso incorrecto');
  const { provider, system, prompt } = req.body || {};
  if (!Object.hasOwn(P, provider)) return fail(400, 'Proveedor no válido');
  if (typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim() || system.length > 2000 || prompt.length > 60000)
    return fail(400, 'Entrada vacía o demasiado larga');
  const now = Date.now();
  while (hits.length && now - hits[0] > 60000) hits.shift();
  if (hits.length >= 30) return fail(429, 'Demasiadas llamadas, espera un minuto');
  hits.push(now);
  const cfg = P[provider], key = process.env[cfg.key], model = cfg.model();
  if (!key || !model) return fail(503, `Falta la clave o el modelo de ${provider}`);
  try {
    const [url, headers, body] = cfg.req(model, key, system, prompt);
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(55000) });
    if (!r.ok) return fail(502, `El proveedor respondió ${r.status}`);
    const [text, input = 0, output = 0] = cfg.out(await r.json());
    if (!text) return fail(502, 'Respuesta vacía del proveedor');
    res.status(200).json({ text, input, output, model });
  } catch (e) { fail(504, e.name === 'TimeoutError' ? 'Tiempo de espera agotado' : 'Error de conexión'); }
};
