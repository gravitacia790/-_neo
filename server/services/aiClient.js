const { redact } = require('./aiPrivacy');

const { assertExternalAiEnabled, enabled, topicsOnly } = require('./aiAccess');

const { fixedPrompt } = require('./aiTopics');

function getAiClient(feature, purpose) {
  if (!feature && !enabled(purpose)) return null;
  assertExternalAiEnabled(purpose);
  const keyName = 'YANDEX_API_KEY';
  const apiKey = (process.env[keyName] || '').trim();
  const folder = (process.env.YANDEX_FOLDER_ID || '').trim();
  const missing = !apiKey ? keyName : !folder ? 'YANDEX_FOLDER_ID' : '';

  if (missing) {
    if (!feature) return null;
    const error = new Error(`${feature} пока не подключён: задайте ${missing} на сервере.`);
    error.status = 503;
    throw error;
  }

  const baseUrl = 'https://ai.api.cloud.yandex.net/v1/';
  const headers = {
    Authorization: 'Api-Key ' + apiKey,
    'Content-Type': 'application/json',
  };
  headers['x-folder-id'] = folder;
  headers['x-data-logging-enabled'] = 'false';

  return {
    answerModel: `gpt://${folder}/${process.env.YANDEX_ANSWER_MODEL || 'yandexgpt-5.1'}`,
    profileEmbeddingModel: `emb://${folder}/text-embeddings-v2-doc/latest`,
    queryEmbeddingModel: `emb://${folder}/text-embeddings-v2-query/latest`,
    request(path, payload, timeoutMs) {
      assertExternalAiEnabled(purpose);
      // Allow only the two expected text payloads. Check the final input before fetch.
      if (path !== 'responses' && path !== 'embeddings') throw new Error('Unsupported AI request');
      if (topicsOnly() && (path !== 'responses' || !['advice', 'plan'].includes(purpose))) {
        throw Object.assign(new Error('Внешняя индексация выключена.'), { status: 403 });
      }
      const body = topicsOnly()
        ? { model: this.answerModel, input: fixedPrompt(purpose, redact(payload.topicQuestion || '')) }
        : { model: payload.model, input: redact(payload.input) };
      if (path === 'responses') {
        body.store = false;
        if (payload.max_output_tokens !== undefined) body.max_output_tokens = payload.max_output_tokens;
      } else body.encoding_format = 'float';
      return fetch(baseUrl + path, {
        method: 'POST',
        redirect: 'error',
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

module.exports = { assertExternalAiEnabled, getAiClient, getOutputText };
