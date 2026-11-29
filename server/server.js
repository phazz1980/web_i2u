'use strict';
/**
 * HTTP API для ino2ubi: POST /api/convert -> готовый .ubi
 * Запуск: npm start   (PORT=3000, PUBLIC_URL=https://example.com при развёртывании за прокси)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { convert, toUtf16Le } = require('../cli/ino2ubi.js');

const MAX_SKETCH = 100 * 1024;
const TTL_MS = 10 * 60 * 1000;
const MAX_FILES = 200;

const rules = fs.readFileSync(path.join(__dirname, '..', 'AI_INSTRUCTIONS.md'), 'utf8');
const instructionsTpl = fs.readFileSync(path.join(__dirname, '..', 'ai.txt'), 'utf8');

const files = new Map();
function putFile(buf, filename) {
  const now = Date.now();
  for (const [k, v] of files) if (v.exp < now) files.delete(k);
  while (files.size >= MAX_FILES) files.delete(files.keys().next().value);
  const id = crypto.randomBytes(16).toString('hex');
  files.set(id, { buf, filename, exp: now + TTL_MS });
  return id;
}

// Ограничения на обращения (настраиваются переменными окружения)
const LIMITS = {
  perMinute: Number(process.env.RATE_PER_MINUTE) || 20,   // с одного IP
  perDay: Number(process.env.RATE_PER_DAY) || 200,        // с одного IP
  globalPerHour: Number(process.env.RATE_GLOBAL_PER_HOUR) || 2000 // всего
};
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const hits = new Map(); // ip -> массив меток времени за сутки
let globalHits = [];

function rateLimit(req, res, next) {
  const now = Date.now();
  const ip = req.ip || 'x';
  const arr = (hits.get(ip) || []).filter(t => now - t < DAY);
  globalHits = globalHits.filter(t => now - t < HOUR);
  const lastMin = arr.filter(t => now - t < MIN);
  let retry = 0, msg = '';
  if (lastMin.length >= LIMITS.perMinute) { retry = Math.ceil((MIN - (now - lastMin[0])) / 1000); msg = 'Слишком много запросов: не более ' + LIMITS.perMinute + ' в минуту'; }
  else if (arr.length >= LIMITS.perDay) { retry = Math.ceil((DAY - (now - arr[0])) / 1000); msg = 'Дневной лимит исчерпан: не более ' + LIMITS.perDay + ' запросов в сутки'; }
  else if (globalHits.length >= LIMITS.globalPerHour) { retry = Math.ceil((HOUR - (now - globalHits[0])) / 1000); msg = 'Сервис перегружен, попробуйте позже'; }
  if (retry) {
    res.set('Retry-After', String(retry));
    return res.status(429).json({ ok: false, error: msg, retry_after_seconds: retry });
  }
  arr.push(now);
  globalHits.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < DAY)) hits.delete(k);
  next();
}

function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return req.protocol + '://' + req.get('host');
}

function safeFilename(name) {
  const s = String(name || '').trim().replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_\-]/gu, '_').replace(/^_+|_+$/g, '');
  return (s || 'block') + '.ubi';
}

function summarize(result) {
  const role = r => Object.entries(result.variables).filter(([, v]) => v.role === r).map(([k]) => k);
  return {
    inputs: role('input'),
    outputs: role('output'),
    parameters: role('parameter').concat(result.defines.filter(d => d.role === 'parameter').map(d => d.name)),
    variables: role('variable'),
    functions: Object.keys(result.functions)
  };
}

function runConvert(req, input) {
  const sketch = typeof input.sketch === 'string' ? input.sketch.replace(/^﻿/, '') : '';
  if (!sketch.trim()) return { status: 400, body: { ok: false, error: 'Поле sketch обязательно и не должно быть пустым' } };
  if (Buffer.byteLength(sketch, 'utf8') > MAX_SKETCH) return { status: 413, body: { ok: false, error: 'Скетч больше 100 КБ' } };
  const name = String(input.name || 'Custom Block').trim().slice(0, 100) || 'Custom Block';
  const desc = input.description != null ? String(input.description).slice(0, 2000) : undefined;
  const en = input.enable_input === true || input.enable_input === 'true' || input.enable_input === '1';
  let out;
  try {
    out = convert(sketch, { name, desc, en });
  } catch (e) {
    return { status: 400, body: { ok: false, error: 'Скетч не удалось разобрать: ' + e.message } };
  }
  const summary = summarize(out.result);
  const warnings = [];
  if (!/void\s+setup\s*\(/.test(sketch)) warnings.push('В скетче нет void setup()');
  if (!/void\s+loop\s*\(/.test(sketch)) warnings.push('В скетче нет void loop()');
  if (!summary.inputs.length && !summary.outputs.length && !summary.parameters.length) {
    warnings.push('Не найдено ни одного входа, выхода или параметра: проверьте маркеры // in, // out, // par');
  }
  const buf = toUtf16Le(out.xml);
  const filename = safeFilename(name);
  const id = putFile(buf, filename);
  return {
    status: 200,
    buf,
    filename,
    body: {
      ok: true,
      filename,
      summary,
      warnings,
      download_url: baseUrl(req) + '/api/download/' + id,
      ubi_base64: buf.toString('base64'),
      encoding: 'UTF-16LE with BOM'
    }
  };
}

function sendConvert(req, res, input) {
  const r = runConvert(req, input);
  if (r.status === 200 && (req.query.format === 'ubi' || req.query.format === 'file')) {
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', "attachment; filename=\"block.ubi\"; filename*=UTF-8''" + encodeURIComponent(r.filename));
    return res.send(r.buf);
  }
  res.status(r.status).json(r.body);
}

function openapi(base) {
  return {
    openapi: '3.1.0',
    info: { title: 'ino2ubi API', version: '1.9.0', description: 'Скетч Arduino -> готовый блок FLProg (.ubi)' },
    servers: [{ url: base }],
    paths: {
      '/api/health': { get: { operationId: 'health', summary: 'Проверка готовности сервиса (будит спящий хостинг)', responses: { 200: { description: 'ok: true', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, status: { type: 'string' } } } } } } } } },
      '/api/rules': { get: { operationId: 'getRules', summary: 'Правила написания скетча для конвертера (markdown)', responses: { 200: { description: 'Текст правил', content: { 'text/markdown': { schema: { type: 'string' } } } } } } },
      '/api/convert': {
        post: {
          operationId: 'convertSketch',
          summary: 'Преобразовать скетч в блок FLProg',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: {
              type: 'object', required: ['sketch'],
              properties: {
                sketch: { type: 'string', description: 'Полный текст скетча, до 100 КБ' },
                name: { type: 'string', description: 'Название блока' },
                description: { type: 'string', description: 'Описание блока' },
                enable_input: { type: 'boolean', description: 'Добавить вход En' }
              }
            } } }
          },
          responses: {
            200: { description: 'Готовый блок', content: { 'application/json': { schema: { type: 'object', properties: {
              ok: { type: 'boolean' }, filename: { type: 'string' },
              summary: { type: 'object' }, warnings: { type: 'array', items: { type: 'string' } },
              download_url: { type: 'string' }, ubi_base64: { type: 'string' }
            } } } } },
            400: { description: 'Ошибка запроса или разбора' }
          }
        }
      }
    }
  };
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '300kb' }));

app.get('/api', (req, res) => {
  res.type('text/markdown; charset=utf-8').send(instructionsTpl.replace(/\{API\}/g, baseUrl(req)));
});
app.get('/api/health', (req, res) => res.json({ ok: true, status: 'ready', version: '1.9.0' }));
app.get('/api/rules', (req, res) => res.type('text/markdown; charset=utf-8').send(rules));
app.get('/api/openapi.json', (req, res) => res.json(openapi(baseUrl(req))));
app.post('/api/convert', rateLimit, (req, res) => sendConvert(req, res, req.body || {}));
app.get('/api/convert', rateLimit, (req, res) => sendConvert(req, res, req.query));
app.get('/api/download/:id', rateLimit, (req, res) => {
  const f = files.get(req.params.id);
  if (!f || f.exp < Date.now()) return res.status(404).json({ ok: false, error: 'Файл не найден или срок хранения истёк' });
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Disposition', "attachment; filename=\"block.ubi\"; filename*=UTF-8''" + encodeURIComponent(f.filename));
  res.send(f.buf);
});
app.use((err, req, res, next) => {
  const status = err.status || 400;
  res.status(status).json({ ok: false, error: status === 413 ? 'Запрос слишком большой' : 'Неверный запрос: ' + err.message });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log('ino2ubi API: http://localhost:' + port + '/api'));
}
module.exports = app;
