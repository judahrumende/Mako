/** Build a literal substring match for SQL LIKE ... ESCAPE '\'. */
export function literalContains(query: string): string {
  return `%${query.replace(/[%_\\]/g, ch => `\\${ch}`)}%`;
}
