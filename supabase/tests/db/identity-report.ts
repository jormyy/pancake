export async function writeIdentityReport(name: 'rookies' | 'never-played' | 'rookie-season-totals', rows: string[]) {
  await Deno.mkdir('evidence', { recursive: true })
  await Deno.writeTextFile(`evidence/${name}.tsv`, rows.join('\n') + '\n')
}
