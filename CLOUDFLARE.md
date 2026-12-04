# QADAM-ды Cloudflare Workers-те іске қосу

Сайт Vercel-дегідей жұмыс істейді. Дерекқор сол Turso (`qadam`) болып қалады, деректерді көшірудің қажеті жоқ.

- `worker/index.js`: `/api/*` сұраныстарын сол Express серверге (`server/app.js`) береді.
- `public/`: беттер мен файлдар. Оларды Cloudflare Worker-ді іске қоспай береді, сондықтан олар сұраныс лимитіне кірмейді.
- `wrangler.jsonc`: Cloudflare баптаулары. Worker Turso-ға жақын, Токиода іске қосылады.
- `public/_headers`: қауіпсіздік тақырыптары (Vercel-дегі `vercel.json` сияқты).

## 1-қадам. Аккаунт және тариф

1. https://dash.cloudflare.com сайтында тіркеліңіз.
2. **Workers & Pages → Plans** бөлімінде **Workers Paid** ($5/ай) тарифін қосыңыз. Ақысыз тарифте бір сұранысқа 10 мс CPU уақыты ғана беріледі. Кіру мен тіркелу (құпиясөзді тексеру) одан ұзақ жүреді, сондықтан ақысыз тарифте олар істемейді.

## 2-қадам. Репозиторийді қосу

1. **Workers & Pages → Create → Import a repository** басыңыз.
2. GitHub-ты қосып, `qadam-history` репозиторийін таңдаңыз.
3. Баптаулар:
   - **Build command**: `npm run check`
   - **Deploy command**: `npx wrangler deploy`
   - **Production branch**: `main`
4. **Create and deploy** басыңыз. Алғашқы жариялау кілттерсіз құлайды, бұл қалыпты жағдай. 3-қадамнан кейін қайта жариялаймыз.

## 3-қадам. Кілттер (Secrets)

Worker бетінде **Settings → Variables and Secrets** ашып, әрқайсысын **Secret** түрінде қосыңыз. Мәндерін Vercel → Settings → Environment Variables бөлімінен алыңыз:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `ORGANIZER_PIN`
- `RESEND_API_KEY`, `MAIL_FROM`, `SITE_URL`: Vercel-де болса ғана

Кілттерді ешкімге жібермеңіз және кодқа жазбаңыз. **Add variables and deploy** басқаннан кейін GitHub-тан құрастыруды қайта іске қосыңыз: **Deployments** бетінде құлаған жолдың **... → Retry build** (немесе `main`-ге жаңа commit). `workers.dev` мекенжайы GitHub-тан алғашқы сәтті жариялаудан кейін ғана ашылады (`wrangler.jsonc` ішіндегі `workers_dev: true`).

## 4-қадам. Тексеру

1. Сайт `https://qadam-history.<сіздің-атыңыз>.workers.dev` мекенжайында ашылады.
2. Кіріп, бір бетті ашыңыз. Организатор кабинетін ашып, оқушылар тізімін қараңыз.
3. Қате шықса: Worker → **Observability → Logs**.

Бәрі дұрыс істесе, оқушыларға осы мекенжайды беріңіз. Vercel-дегі сайт сол дерекқорды қолданады, сондықтан екеуі қатар тұра береді. Кейін Vercel жобасын тоқтатуға болады.

## Шектеулер

- Workers Paid тарифіне айына 10 млн сұраныс кіреді, одан асқанына әр 1 млн сұраныс үшін шамамен $0,30 төленеді. Лимит асқанда сайт тоқтамайды.
- Turso ақысыз тарифінде айына 10 млн жазба бар. Оқушылар көп болса, Turso Developer ($5.99/ай) тарифін қосыңыз.
