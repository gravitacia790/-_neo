function getAiClient(feature) {
  const yandex = process.env.AI_PROVIDER === 'yandex';
  const keyName = yandex ? 'YANDEX_API_KEY' : 'OPENAI_API_KEY';
  const apiKey = (process.env[keyName] || '').trim();
  const folder = (process.env.YANDEX_FOLDER_ID || '').trim();
  const missing = !apiKey ? keyName : yandex && !folder ? 'YANDEX_FOLDER_ID' : '';

  if (missing) {
    if (!feature) return null;
    const error = new Error(`${feature} пока не подключён: задайте ${missing} на сервере.`);
    error.status = 503;
    throw error;
  }

  const baseUrl = yandex ? 'https://ai.api.cloud.yandex.net/v1/' : 'https://api.openai.com/v1/';
  const headers = {
    Authorization: (yandex ? 'Api-Key ' : 'Bearer ') + apiKey,
    'Content-Type': 'application/json',
  };
  if (yandex) {
    headers['x-folder-id'] = folder;
    headers['x-data-logging-enabled'] = 'false';
  }
  const openAiEmbedding = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';

  return {
    answerModel: yandex
      ? `gpt://${folder}/${process.env.YANDEX_ANSWER_MODEL || 'yandexgpt-5.1'}`
      : process.env.OPENAI_ANSWER_MODEL || 'gpt-5.4-mini',
    profileEmbeddingModel: yandex ? `emb://${folder}/text-embeddings-v2-doc/latest` : openAiEmbedding,
    queryEmbeddingModel: yandex ? `emb://${folder}/text-embeddings-v2-query/latest` : openAiEmbedding,
    request(path, payload, timeoutMs) {
      const body = yandex && path === 'responses' ? { ...payload, store: false } : payload;
      return fetch(baseUrl + path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    },
  };
}

function getOutputText(data) {
  const text = typeof data?.output_text === 'string' ? data.output_text.trim() : '';
  if (text || !Array.isArray(data?.output)) return text;
  return data.output
    .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

module.exports = { getAiClient, getOutputText };
