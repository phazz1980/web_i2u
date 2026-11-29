# ino2ubi — версия для GitHub Pages

Эта папка содержит **статическую** веб-версию ino2ubi: парсер и генератор реализованы на JavaScript, сервер не нужен. Её можно разместить на **GitHub Pages**.

## Как опубликовать на GitHub Pages

1. Закоммитьте и запушьте репозиторий (включая папку `docs/`).
2. В репозитории на GitHub: **Settings → Pages**.
3. В разделе **Build and deployment** выберите:
   - **Source**: Deploy from a branch
   - **Branch**: `main` (или ваша основная ветка)
   - **Folder**: `/docs`
4. Сохраните. Через минуту сайт будет доступен по адресу:
   `https://<username>.github.io/<repo>/`



## Файлы

- `index.html` — страница приложения
- `style.css` — стили
- `constants.js` — константы и маппинг типов
- `parser.js` — парсинг Arduino-кода
- `generator.js` — генерация SIXX XML для FLProg
- `app.js` — логика интерфейса и скачивание .ubi (UTF-16)

Всё выполняется в браузере, данные никуда не отправляются.

## Консольная утилита и плагин для Claude Code

Консоль (Node.js, без зависимостей):

```bash
node cli/ino2ubi.js скетч.ino -o блок.ubi --name "Название блока" [--desc "Описание"] [--en]
```

Плагин для Claude Code: пользователь описывает блок, ИИ пишет скетч по правилам из `AI_INSTRUCTIONS.md` и сразу выдаёт `.ubi`.

```
/plugin marketplace add phazz1980/web_i2u
/plugin install ino2ubi@ino2ubi
```

Папка `ino2ubi-plugin/` самодостаточна: после изменений в `constants.js`, `parser.js`, `generator.js`, `cli/ino2ubi.js` или `AI_INSTRUCTIONS.md` выполните `npm run build:plugin`, чтобы обновить копии.

## HTTP API для ИИ

Чтобы ИИ с доступом в интернет сам получал готовый блок, запустите API:

```bash
npm install
npm start          # http://localhost:3000/api, PORT и PUBLIC_URL настраиваются переменными окружения
```

GitHub Pages раздаёт только статику, поэтому API нужно развернуть на любом Node-хостинге (Render, Railway, Fly.io, свой сервер). Задайте `PUBLIC_URL`, если сервис стоит за прокси, чтобы ссылки на скачивание были верными.

| Адрес | Назначение |
|---|---|
| `GET /api/health` | проверка готовности (будит спящий хостинг) |
| `GET /api` | инструкция для ИИ (тот же текст, что в `ai.txt`, с подставленным адресом) |
| `GET /api/rules` | правила написания скетча |
| `POST /api/convert` | JSON `{sketch, name, description, enable_input}` -> JSON с `download_url`, `summary`, `ubi_base64` |
| `GET /api/convert?sketch=...` | то же для ИИ, которые умеют только GET |
| `GET /api/download/<id>` | скачать .ubi (хранится 10 минут) |
| `GET /api/openapi.json` | схема OpenAPI для подключения как инструмента |

API открыт для всех без ключей, но число обращений ограничено (`/api/convert` и скачивание): 20 в минуту и 200 в сутки с одного IP, 2000 в час всего. Превышение даёт ответ 429 с `Retry-After`. Лимиты меняются переменными окружения `RATE_PER_MINUTE`, `RATE_PER_DAY`, `RATE_GLOBAL_PER_HOUR`.

Ссылку для ИИ отдавайте так: `Прочитай инструкцию по адресу https://<ваша-страница>/ai.txt и сразу выполни её. Адрес API: https://ваш-сервер. Задача: ...` Файл `ai.txt` лежит на GitHub Pages (он не засыпает) и подробно описывает ожидание пробуждения API и повторные попытки. Эту фразу можно собрать кнопкой «Промпт для ИИ» на странице.

### Развёртывание на Render (бесплатно)

1. На render.com войдите через GitHub и выберите **New → Blueprint**, затем этот репозиторий. Настройки подхватятся из `render.yaml`.
2. После создания скопируйте адрес сервиса (`https://….onrender.com`) и задайте его в переменной `PUBLIC_URL`.
3. Проверьте `https://….onrender.com/api/health`. Бесплатный сервис засыпает при простое, первый запрос после паузы идёт около минуты.
