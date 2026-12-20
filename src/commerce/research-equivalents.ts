// Specific descriptions of supported deliverables in public notices. These
// expressions deliberately require the object and operation together.
export const researchEquivalents:Record<string,RegExp[]>={
  "csv-cleanup":[
    /(?:^| )(?:eliminacion|supresion|deduplicacion) de (?:filas|registros|datos) duplicad[oa]s (?:de|en) (?:archivos? )?csv(?: |$)/,
    /(?:^| )(?:suppression|elimination|deduplication) des? (?:lignes|enregistrements) doublons (?:des? |dans (?:les )?)?(?:fichiers? )?csv(?: |$)/,
    /(?:^| )(?:remocao|eliminacao|deduplicacao) de (?:linhas|registros) duplicad[oa]s (?:de|em|do) (?:arquivos? )?csv(?: |$)/,
    /(?:^| )(?:csv dateien bereinigen|duplikate aus csv entfernen|doppelte csv zeilen entfernen)(?: |$)/,
    /(?:csv(?: 文件|文件)?(?:中的|中的重复|中)?重复行(?:清理|删除|去重)|去除\s*csv(?: 文件|文件)?中的重复行)/u,
    /(?:^| )(?:czyszczeni(?:e|a) (?:plikow )?csv|deduplikacj(?:a|i) (?:plikow )?csv|usuwanie zduplikowanych wierszy z (?:plikow )?csv)(?: |$)/u,
    /(?:^| )(?:очищення (?:файлів )?csv|видалення дублікатів (?:рядків )?csv|дедуплікація csv)(?: |$)/u
  ],
  "feedback-analysis":[
    /(?:^| )(?:analisis de (?:resultados de )?encuestas de (?:clientes|satisfaccion)|analise de (?:resultados de )?pesquisas de satisfacao)(?: |$)/,
    /(?:^| )(?:analyse des (?:resultats des )?enquetes de satisfaction|analyse des retours clients)(?: |$)/,
    /(?:^| )(?:auswertung von kundenbefragungen|analyse von kundenfeedback)(?: |$)/,
    /(?:^| )(?:analiz(?:a|y) (?:wynikow )?ankiet (?:zadowolenia )?klientow|аналіз (?:результатів )?опитувань клієнтів)(?: |$)/u
  ],
  webvtt:[
    /(?:^| )(?:conversion de (?:subtitulos|fichiers? srt) (?:de srt )?(?:a|en|vers|para) webvtt|konvertierung von srt (?:nach|zu) webvtt)(?: |$)/,
    /(?:^| )(?:konwersja srt (?:do|na) webvtt|конвертація srt (?:у|в|до) webvtt)(?: |$)/u
  ],
  calendar:[
    /(?:^| )(?:conversion de (?:eventos|calendarios) (?:a|en) icalendar|conversion de (?:dates|evenements) (?:en|vers) icalendar|conversao de eventos (?:em|para) icalendar)(?: |$)/,
    /(?:^| )(?:konwersja wydarzen do icalendar|конвертація подій (?:у|в|до) icalendar)(?: |$)/u
  ],
  sitemap:[
    /(?:^| )(?:generacion de mapas? del sitio xml|generation de sitemaps? xml|geracao de sitemaps? xml|erstellung einer? xml sitemap)(?: |$)/,
    /(?:^| )(?:generowanie mapy witryny xml|створення xml карти сайту|генерація xml карти сайту)(?: |$)/u
  ],
  "markdown-outline":[
    /(?:^| )(?:extraccion de encabezados (?:de|en) markdown|extraction des titres markdown|extracao de titulos (?:do|em) markdown)(?: |$)/,
    /(?:^| )(?:wyodrebnianie nagłowkow markdown|ekstrakcja nagłowkow markdown|витяг заголовків markdown)(?: |$)/u
  ],
  "po-extract":[
    /(?:^| )(?:conciliacion de lineas de pedidos de compra|verification des lignes de commandes d achat|conferencia de itens de pedidos de compra)(?: |$)/,
    /(?:^| )(?:uzgadnianie pozycji zamowien zakupu|звірка позицій замовлення на закупівлю)(?: |$)/u
  ],
  "meeting-actions":[
    /(?:^| )(?:lista de acciones de reuniones|liste des actions de reunion|lista de acoes de reuniao)(?: |$)/,
    /(?:^| )(?:lista zadan ze spotkan|перелік завдань зустрічі)(?: |$)/u
  ],
  "alt-text":[
    /(?:^| )(?:teksty alternatywne produktow|opis alternatywny produktu|альтернативний текст товару|альтернативні описи товарів)(?: |$)/u
  ],
  "inventory-app":[
    /(?:^| )(?:rejestr zapasow|ewidencja zapasow|реєстр запасів|облік складських запасів)(?: |$)/u
  ],
  "release-notes":[
    /(?:^| )(?:informacje o wydaniu oprogramowania|notatki wydania oprogramowania|примітки до випуску програмного забезпечення)(?: |$)/u
  ],
  "tone-editor":[
    /(?:^| )(?:warianty tonu e maila|zmiana tonu wiadomosci e mail|зміна тону електронного листа)(?: |$)/u
  ],
  "manual-search":[
    /(?:^| )(?:indeks instrukcji czesci|indeks numerow czesci|індекс інструкцій деталей|індекс номерів деталей)(?: |$)/u
  ],
  "trade-cv":[
    /(?:^| )(?:dopasowanie cv fachowcow|dopasowanie zyciorysow specjalistow|зіставлення резюме фахівців)(?: |$)/u
  ],
  "price-watch":[
    /(?:^| )(?:monitorowanie cen sprzetu|porownanie cen sprzetu|відстеження цін на обладнання)(?: |$)/u
  ],
  "tender-watch":[
    /(?:^| )(?:podsumowanie przetargow branzowych|podsumowanie przetargow branżowych|огляд галузевих тендерів)(?: |$)/u
  ]
};

// Requests for excluded work cannot be treated as a supported deliverable
// merely because a supported term also appears in the notice.
export const excludedResearch=/(?:^| )(?:diagnostico medico|asesoramiento legal|asesoramiento financiero|conseil juridique|conseil financier|diagnostic medical|consultoria juridica|consultoria financeira|diagnostico medico|extraccion de correos|extraction d adresses e mail|web scraping|traducir|traduccion de|traduction de|traducao de)(?: |$)/u;

// The report service analyses supplied responses. Collecting or designing
// surveys requires work outside that service.
export const surveyCollection=/(?:^| )(?:conduct(?:ing)?|administer(?:ing)?|design(?:ing)?|deploy(?:ing)?|field(?:ing)?|run(?:ning)?) (?:a |the |our )?(?:customer satisfaction |customer |employee )?surveys?\b|\b(?:realizacion|diseno|aplicacion) de encuestas|\b(?:realisation|conception|administration) d enquetes|\b(?:realizacao|concepcao|aplicacao) de pesquisas/u;

export const surveyCollectionEastern=/(?:^| )(?:przeprowadzanie|projektowanie) ankiet(?: |$)|(?:^| )(?:проведення|розробка) опитувань(?: |$)/u;

export const negatedPolishUkrainian=/(?:^| )(?:nie (?:potrzebujemy|potrzebny|potrzebna|potrzebne|szukamy|wymagamy)|bez potrzeby|не (?:потрібен|потрібна|потрібні|потрібно|потребуємо|шукаємо|необхідно))(?: |$)/u;
export const intentPolishUkrainian=/(?:^| )(?:potrzebujemy|potrzebny|potrzebna|potrzebne|poszukujemy|wymagana|wymagane|szukamy|потрібен|потрібна|потрібні|потрібно|потребуємо|шукаємо|необхідно)(?: |$)/u;
