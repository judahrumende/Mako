import {allServices} from "./service-catalog.js";
import {locales,translated} from "./offer-translations.js";
import {matchService} from "./service-match.js";
import {excludedResearch,researchEquivalents,surveyCollection,surveyCollectionEastern,negatedPolishUkrainian,intentPolishUkrainian} from "./research-equivalents.js";

export const researchMatchRevision="multilingual-operations-v2";

// Fold Latin accents while retaining marks that distinguish non-Latin words.
const normal=(s:string)=>s.normalize("NFKC").toLowerCase()
  .replace(/\p{Script=Latin}+/gu,part=>part.normalize("NFD").replace(/\p{M}/gu,""))
  .replace(/[^\p{L}\p{M}\p{N}]+/gu," ").trim();
const names=allServices.map(service=>({service,terms:locales.filter(l=>l!=="en").map(l=>normal(translated(service,l).name))}));
const variants:Record<string,RegExp>={
  "csv-cleanup":/(?:^| )(?:limpieza de archivos? csv|nettoyage de fichiers? csv|limpeza de arquivos? csv|csv bereinigung)(?: |$)/,
  "feedback-analysis":/(?:^| )(?:analyse des resultats d enquete|analise de pesquisas de satisfacao|customer satisfaction surveys?|encuestas? de satisfaccion del cliente|enquetes? de satisfaction client)(?: |$)/,
  sitemap:/(?:^| )(?:generacion de sitemap xml|creation de sitemap xml)(?: |$)/,
  webvtt:/(?:^| )srt (?:a|vers|para) webvtt(?: |$)/
};

// These phrases describe the deliverable itself. They are deliberately specific
// to supported offers, so a generic request for data or software cannot match.
const phrases:Record<string,string[]>={
  "csv-cleanup":["CSV 清洗","清洗 CSV","清理 CSV","CSV 去重","CSV クレンジング","CSV 重複削除","CSV 정리","CSV 중복 제거","очистка CSV","удаление дубликатов CSV","تنظيف ملفات CSV","إزالة تكرارات CSV","CSV की सफाई"],
  "feedback-analysis":["问卷分析","调查反馈分析","アンケート分析","顧客アンケート分析","설문 분석","анализ опросов","анализ отзывов клиентов","تحليل الاستبيانات","सर्वेक्षण विश्लेषण"],
  webvtt:["SRT 转 WebVTT","SRT を WebVTT に変換","SRT WebVTT 변환","конвертация SRT в WebVTT","تحويل SRT إلى WebVTT","SRT से WebVTT रूपांतरण"],
  calendar:["事件日历转换","日程转 iCalendar","予定の iCalendar 変換","일정 iCalendar 변환","конвертация календаря событий","تحويل تقويم الأحداث"],
  sitemap:["生成 XML 站点地图","XML 站点地图","生成 XML サイトマップ","XML サイトマップ","XML 사이트맵","XML карта сайта","خريطة موقع XML"],
  "markdown-outline":["Markdown 大纲","Markdown 目录","Markdown 見出し抽出","Markdown 목차","оглавление Markdown","فهرس Markdown"],
  "po-extract":["采购订单明细核对","発注書明細チェック","구매 주문 항목 확인","проверка строк заказа","مراجعة بنود أمر الشراء"],
  "meeting-actions":["会议行动事项清单","会議アクション一覧","회의 실행 항목 목록","реестр задач совещания","سجل إجراءات الاجتماع"],
  "alt-text":["产品替代文本","商品代替テキスト","제품 대체 텍스트","альтернативный текст товара","نص بديل للمنتج"],
  "inventory-app":["库存登记表","在庫台帳","재고 등록부","реестр складских запасов","سجل المخزون"],
  "release-notes":["软件发行说明","ソフトウェアリリースノート","소프트웨어 릴리스 노트","заметки о выпуске ПО","ملاحظات إصدار البرامج"],
  "tone-editor":["邮件语气变体","メールの文体変更","이메일 어조 변형","варианты тона письма","تغيير نبرة البريد"],
  "manual-search":["零件手册索引","部品マニュアル索引","부품 설명서 색인","указатель руководства по деталям","فهرس دليل القطع"],
  "trade-cv":["技工简历匹配","技術職履歴書照合","기술직 이력서 매칭","сопоставление резюме специалистов"],
  "price-watch":["设备价格跟踪","機器価格追跡","장비 가격 추적","отслеживание цен оборудования"],
  "tender-watch":["行业招标摘要","業界入札要約","업계 입찰 요약","сводка отраслевых тендеров"]
};
const extra=new Map(Object.entries(phrases).map(([id,terms])=>[id,terms.map(normal)]));
function contains(value:string,term:string){
  if(!term)return false;
  // Chinese and Japanese do not use spaces between every word.
  if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(term))return value.includes(term);
  return (" "+value+" ").includes(" "+term+" ");
}
const negative=/(?:^| )(?:no|not|never|sin|nao|sem|pas|sans|kein|keine|ohne|nicht|не|нет|不要|不需要|无需|不想|無需|必要ない|必要ありません|不要です|필요 없|필요하지|لا نحتاج|لا اريد|ليس|नहीं)(?: |$)/u;
const embeddedNegative=/(?:don t|doesn t|isn t|no longer|not needed|not required|不需要|不需要|无需|無需|不想|不要|不必要|必要ない|必要ありません|不要です|필요\s*없|필요하지|لا نحتاج|لا أحتاج|لا اريد|لا أريد|не нужен|не нужна|не нужны|не нужно|не требуется|नहीं चाहिए)/u;
const intent=/(?:^| )(?:need|needs|needed|looking for|seeking|request|requests|problem|issues?|errors?|duplicates?|manual|struggling|complaints?|necesit(?:o|amos|a)|buscamos|se solicita|se requieren?|problemas?|errores?|duplicados?|besoin|recherchons|recherche de|appel d offres|problemes?|erreurs?|doubles?|precisamos|preciso|busca se|procuramos|problemas?|erros?|duplicatas?|brauchen|suchen|ausschreibung|probleme|fehler|нужен|нужна|нужны|нужно|требуется|ищем|ошибки|نحتاج|أحتاج|مطلوب|مشكلة|चाहिए|ज़रूरत|जरूरत)(?: |$)/u;
const embeddedIntent=/(?:需要|正在寻找|正在尋找|寻找|尋找|问题|問題|重复|重複|必要です|必要な|探しています|困っています|エラー|必要と|求めて|필요|찾고 있|문제|중복)/u;

export function hasBuyingSignal(text:string){
  if(!text || text.length>12000)return false;
  const value=normal(text);
  if(negative.test(value)||embeddedNegative.test(value)||negatedPolishUkrainian.test(value))return false;
  return intent.test(value)||embeddedIntent.test(value)||intentPolishUkrainian.test(value);
}

export function researchMatch(text:string,allowed:readonly string[]){
  if(!text || text.length>12000 || !allowed.length)return;
  const value=normal(text);
  if(negative.test(value)||embeddedNegative.test(value)||negatedPolishUkrainian.test(value)||
    excludedResearch.test(value)||surveyCollection.test(value)||surveyCollectionEastern.test(value))return;
  const matches=names.filter(({service,terms})=>terms.some(t=>contains(value,t))||
    extra.get(service.id)?.some(t=>contains(value,t))||variants[service.id]?.test(" "+value+" ")||
    researchEquivalents[service.id]?.some(pattern=>pattern.test(value)));
  if(!matches.length)return matchService(text,allowed);
  if(matches.length!==1)return;
  // Validate the original text against the existing safety and scope checks.
  return matchService(text+" "+matches[0].service.keywords[0],allowed);
}
