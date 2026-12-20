import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { studio } from "../commerce/products/studio.js";
import { fulfilService, verifyService } from "../commerce/service-catalog.js";
import library from "../commerce/business-library.json" with { type: "json" };

const get = (id:string) => studio.find(p => p.id === id)!;

describe("Studio downloads", () => {
  it("covers the first 17 library entries in order", () => {
    expect(studio.map(p => p.id)).toEqual(library.slice(0,17).map(p => p.id));
  });
  for (const p of studio) {
    it(p.id + " replays exactly and refuses corrupted files or unsafe fields", () => {
      const file = fulfilService(p.id,p.example);
      expect(file).toEqual(p.build(p.example));
      expect(verifyService(p.id,p.example,file)).toBe(true);
      expect(p.check(p.example,file.content + "!")).toBe(false);
      for (const bad of [" ",p.example + "<script>",p.example + "\u0000","x".repeat(65537)]) {
        expect(() => p.build(bad)).toThrow();
        expect(p.check(bad,file.content)).toBe(false);
      }
    });
  }
  it("solves all fraction questions and reduces each answer", () => {
    for (let d=2; d<=9; d++) {
      const text = get("maths-packs").build("Class | "+d).content;
      const questions = [...text.matchAll(/(\d+)\/(\d+) \+ (\d+)\/(\d+)/g)];
      const keys = [...text.matchAll(/<li>\d\.\d   (\d+)(?:\/(\d+))?<\/li>/g)];
      expect(questions.length).toBe(32);
      questions.forEach((q,i) => {
        const [,a,b,c,e] = q.map(Number);
        const n = Number(keys[i][1]), den = Number(keys[i][2] ?? 1);
        expect(n*b*e).toBe((a*e+c*b)*den);
        for (let j=2; j<=den; j++) if (den%j === 0) expect(n%j).not.toBe(0);
      });
    }
  });
  it("uses cents for line totals and rejects spreadsheet formula prefixes", () => {
    const po = get("po-extract");
    expect(po.build(po.example).content).toContain("3.45,OK\r\nPO-1,B2,2,3,6.01,6.00,MISMATCH");
    for (const prefix of ["=", "+", "-", "@", "＝"]) {
      expect(() => po.build(prefix+po.example)).toThrow();
      expect(() => get("study-cards").build(prefix+"x|y|z")).toThrow();
    }
  });
  it("sorts real closing days and rejects impossible dates or credential URLs", () => {
    const p = get("grant-watch");
    const text = p.build(p.example+"\n"+p.example.replace("03-01","02-28")).content;
    expect(text.indexOf("02-28")).toBeLessThan(text.indexOf("03-01"));
    expect(() => p.build(p.example.replace("03-01","02-29"))).toThrow();
    expect(() => p.build(p.example.replace("example.org","user:pass@example.org"))).toThrow();
  });
  it("keeps the offline marker fixed and hash-authorised across class labels", () => {
    const file = get("maths-packs").build('Math & "Logic" | 5').content;
    const code = file.match(/<script>([\s\S]+?)<\/script>/)?.[1]!;
    expect(code).not.toContain("Logic");
    expect(file).toContain("script-src 'sha256-" + createHash("sha256").update(code).digest("base64") + "'");
    expect(file).toContain("default-src 'none'");
  });
  it("prints each requested shot and includes approval and handoff fields", () => {
    const p = get("photo-portal");
    const file = p.build(p.example).content;
    expect(file).toContain('type="checkbox"> family</label>');
    expect(file).toContain("Approved frame numbers<textarea>");
    expect(file).toContain("Private gallery");
    expect(file).not.toContain("<script");
  });
  it("renders static text safely", () => {
    const p = get("wedding-site");
    expect(p.build(p.example).content).toContain("Sam &amp; Lee");
    expect(() => get("pet-portraits").build('Pip|dog|url(https://example.org)')).toThrow();
  });
});
