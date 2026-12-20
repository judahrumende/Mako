import {describe,expect,it} from "vitest";
import {hasBuyingSignal,researchMatch} from "../commerce/research-match.js";
import {websiteEvidence} from "../commerce/channel-websites.js";

const allowed=["csv-cleanup","feedback-analysis","webvtt","sitemap","po-extract","inventory-app"];
describe("multilingual research",()=>{
  it.each([
    ["我们需要清理 CSV 文件中的重复行","csv-cleanup"],
    ["CSV 重複削除が必要です","csv-cleanup"],
    ["CSV 중복 제거가 필요합니다","csv-cleanup"],
    ["Нужна очистка CSV","csv-cleanup"],
    ["نحتاج تنظيف ملفات CSV","csv-cleanup"],
    ["हमें CSV की सफाई चाहिए","csv-cleanup"],
    ["需要库存登记表","inventory-app"],
    ["商品代替テキストが必要です","alt-text"],
    ["Necesitamos limpieza de CSV","csv-cleanup"],
    ["Precisamos de limpeza de CSV","csv-cleanup"]
  ])("recognises a specific requested deliverable in %s",(text,id)=>{
    expect(hasBuyingSignal(text)).toBe(true);
    expect(researchMatch(text,[...allowed,"alt-text"])).toBe(id);
  });
  it.each([
    "我们不需要清理 CSV 文件",
    "CSV 重複削除は必要ありません",
    "CSV 중복 제거가 필요 없어요",
    "Нам не нужна очистка CSV",
    "لا نحتاج تنظيف ملفات CSV",
    "No necesito limpieza de CSV",
    "We don't need CSV cleanup"
  ])("rejects a negated request in %s",text=>{
    expect(hasBuyingSignal(text)).toBe(false);
    expect(researchMatch(text,allowed)).toBeUndefined();
  });
  it("rejects ambiguity, unrelated work and unapproved offers",()=>{
    expect(researchMatch("我们需要清理 CSV 和问卷分析",allowed)).toBeUndefined();
    expect(researchMatch("需要修复网站登录故障",allowed)).toBeUndefined();
    expect(researchMatch("需要库存登记表",["csv-cleanup"])).toBeUndefined();
    expect(researchMatch("需要字幕转换",allowed)).toBeUndefined();
    expect(hasBuyingSignal("Our CSV cleanup service is available")).toBe(false);
  });
  it.each([
    ["Eliminación de filas duplicadas en CSV","csv-cleanup"],
    ["Suppression des lignes doublons des fichiers CSV","csv-cleanup"],
    ["Remoção de linhas duplicadas em CSV","csv-cleanup"],
    ["Duplikate aus CSV entfernen","csv-cleanup"],
    ["Analyse des résultats des enquêtes de satisfaction","feedback-analysis"],
    ["Generación de mapas del sitio XML","sitemap"],
    ["Extracción de encabezados en Markdown","markdown-outline"],
    ["Conciliación de líneas de pedidos de compra","po-extract"]
  ])("matches a specific operation and object in %s",(text,id)=>{
    expect(researchMatch(text,[...allowed,"markdown-outline"])).toBe(id);
    expect(researchMatch(text,[])).toBeUndefined();
  });
  it.each([
    "No se requiere eliminación de filas duplicadas en CSV",
    "Traducción de informes de feedback analysis",
    "Conseil juridique et XML sitemap",
    "Eliminación de filas duplicadas en CSV y generación de mapas del sitio XML",
    "Eliminación de filas duplicadas de bases de datos"
  ])("rejects excluded or ambiguous work in %s",text=>{
    expect(researchMatch(text,["csv-cleanup","feedback-analysis","sitemap"])).toBeUndefined();
  });
  it.each([
    ["Potrzebujemy czyszczenia plików CSV","csv-cleanup"],
    ["Potrzebujemy czyszczenie plików CSV","csv-cleanup"],
    ["Poszukujemy analizy wyników ankiet klientów","feedback-analysis"],
    ["Potrzebujemy konwersja SRT do WebVTT","webvtt"],
    ["Потрібно очищення файлів CSV","csv-cleanup"],
    ["Шукаємо аналіз результатів опитувань клієнтів","feedback-analysis"],
    ["Потрібна конвертація SRT у WebVTT","webvtt"],
    ["Потрібно створення XML карти сайту","sitemap"]
  ])("recognises Polish and Ukrainian request wording in %s",(text,id)=>{
    // Inflected nouns are accepted only when their specific operation is known.
    expect(hasBuyingSignal(text)).toBe(true);
    expect(researchMatch(text,["csv-cleanup","feedback-analysis","webvtt","sitemap"])).toBe(id);
  });
  it.each([
    "Nie potrzebujemy czyszczenie plików CSV",
    "Не потрібно очищення файлів CSV",
    "Не потребуємо конвертація SRT у WebVTT",
    "Consultancy Services for Conducting Customer Satisfaction Surveys for KW&SC"
  ])("rejects negated or out of scope requests in %s",text=>{
    expect(researchMatch(text,allowed)).toBeUndefined();
  });
  it.each([
    ["Opis alternatywny produktu","alt-text"],
    ["Реєстр запасів","inventory-app"],
    ["Примітки до випуску програмного забезпечення","release-notes"],
    ["Індекс номерів деталей","manual-search"],
    ["Monitorowanie cen sprzętu","price-watch"],
    ["Огляд галузевих тендерів","tender-watch"]
  ])("recognises specific Polish and Ukrainian deliverables in %s",(text,id)=>{
    expect(researchMatch(text,[id])).toBe(id);
  });
  it("extracts bounded website evidence using non-Latin punctuation",()=>{
    const site={businessId:"b",channel:"website" as const,url:"https://buyer.example.org/page",
      buyer:"Buyer",buyerId:"domain:buyer.example.org",country:"CN",locale:"zh-CN",
      serviceId:"csv-cleanup",permission:"Owner approved"};
    expect(websiteEvidence({...site,serviceId:"inventory-app"},"需要库存登记表。",Date.now())?.evidence).toBe("需要库存登记表。");
    const evidence=websiteEvidence(site,"介绍。我们需要清理 CSV 文件。其他信息。",Date.now());
    expect(evidence?.evidence).toBe("我们需要清理 CSV 文件。");
    expect(websiteEvidence(site,"我们不需要清理 CSV 文件。",Date.now())).toBeUndefined();
  });
});
