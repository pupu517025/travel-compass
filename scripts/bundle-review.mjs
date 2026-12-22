// Ship the page and its review rules in a single HTTP response.
import {readFile, writeFile} from 'node:fs/promises';

const rules = await readFile('dist/services/review.js', 'utf8');
const tag = '<script src="services/review.js"></script>';
for (const file of ['dist/admin.html', 'dist/index.html']) {
  const html = await readFile(file, 'utf8');
  if (!html.includes(tag)) throw new Error('Missing review script in ' + file);
  await writeFile(file, html.replace(tag, () => '<script>\n' + rules.replace(/<\/script/gi, '<\\/script') + '\n</script>'));
}
