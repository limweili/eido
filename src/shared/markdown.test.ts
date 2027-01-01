import { describe, expect, it } from 'vitest'
import {
  isDirectMarkdownHref,
  linkLocalFiles,
  localFileTarget,
  markdownProseOnly,
  neutralizeUnsafeMarkdownLinks,
  normalizeMarkdownTransport,
  renderMarkdown,
  restoreEncodedLetters,
  rewriteMarkdownProse,
} from './markdown'

describe('renderMarkdown', () => {
  it('renders the complete paper hierarchy as one safe document', () => {
    const markdown = [
      '# Heading one',
      '',
      '## Heading two',
      '',
      '### Heading three',
      '',
      'Paper with **weight**, *emphasis*, ~~a retired thought~~, ==a mark==, `inline code`, and [a link](https://eido.test/prose).',
      '',
      '- An ordinary item',
      '- [ ] An open task',
      '- [x] A finished task',
      '',
      '1. First numbered thought',
      '',
      '> A quoted thought',
      '',
      '```txt',
      'const paper = true',
      '```',
      '',
      '| Voice | Face |',
      '| --- | --- |',
      '| Paper | Open Sans |',
      '',
      '---',
    ].join('\n')

    expect(renderMarkdown(markdown)).toBe([
      '<h1>Heading one</h1>',
      '<h2>Heading two</h2>',
      '<h3>Heading three</h3>',
      '<p>Paper with <strong>weight</strong>, <em>emphasis</em>, <del>a retired thought</del>, <mark>a mark</mark>, <code>inline code</code>, and <a href="https://eido.test/prose" target="_blank">a link</a>.</p>',
      '<ul>',
      '<li>An ordinary item</li>',
      '<li class="task"><label><input type="checkbox" disabled />An open task</label></li>',
      '<li class="task done"><label><input type="checkbox" checked disabled />A finished task</label></li>',
      '</ul>',
      '<ol>',
      '<li>First numbered thought</li>',
      '</ol>',
      '<blockquote><p>A quoted thought</p></blockquote>',
      '<pre><code>const paper = true</code></pre>',
      '<table>',
      '<thead><tr><th scope="col">Voice</th><th scope="col">Face</th></tr></thead>',
      '<tbody>',
      '<tr><td>Paper</td><td>Open Sans</td></tr>',
      '</tbody>',
      '</table>',
      '<hr />',
    ].join('\n'))
  })

  it('restores Markdown that arrived through an escaped rich-text transport', () => {
    const transported = '\\\\### Design Brief\\n\\\\**Goal\\\\** &#x20;\\nCreate a visual control surface.'
    const expected = '<h3>Design Brief</h3>\n<p><strong>Goal</strong> Create a visual control surface.</p>'

    expect(renderMarkdown(transported)).toBe(expected)
  })

  it.each([
    ['a heading', String.raw`\\# Plan\n\\_one\\_`, '# Plan\n_one_'],
    ['bold words', String.raw`\**Goal\** two\nthree`, '**Goal** two\nthree'],
    ['a heading in a later line', String.raw`One\n\n  \\## Two \[x\]`, 'One\n\n  ## Two [x]'],
    ['bold words in a later line', String.raw`One\n\**Two\**`, 'One\n**Two**'],
  ])('restores text that arrived with all its line ends escaped: %s', (_, arrived, expected) => {
    expect(normalizeMarkdownTransport(arrived)).toBe(expected)
  })

  it.each([
    ['a path beside a star', String.raw`C:\new_folder 2\*3 end`],
    ['a path in brackets', String.raw`\[C:\new\] and \_x`],
    ['a typed heading sign', String.raw`\# Plan for C:\new`],
    ['typed bold signs', String.raw`\*\*Goal\*\* C:\new`],
    ['a formula', String.raw`\neq \_x \nu\*y`],
    ['an escaped sign after the letters', String.raw`a\n\*b\* and\n\_c`],
    ['a table', `| a | b |\n| - | - |\n| ${String.raw`C:\new 2\*3`} | c |`],
    ['code', `2\\*3\n\n\`\`\`js\nprint("${String.raw`a\nb`}")\n\`\`\``],
    ['a line of escaped text in a longer text', String.raw`\\# Plan\n\**Goal\**` + '\n\nEnd'],
    ['the same with an old line end', String.raw`\\# Plan\n\**Goal\**` + '\rEnd'],
    ['a tag', String.raw`\\#one C:\new 2\*3`],
    ['a heading without a line end', String.raw`\\# Plan \*x`],
  ])('leaves the letters that the user typed: %s', (_, text) => {
    expect(normalizeMarkdownTransport(text)).toBe(text)
  })

  it('leaves the letters that the user typed before a space at the end of the line', () => {
    expect(normalizeMarkdownTransport(String.raw`C:\new 2\*3&#x20;`)).toBe(String.raw`C:\new 2\*3 `)
  })

  it('shows a table with a path and code with a line end sign as they are', () => {
    expect(renderMarkdown(`| a | b |\n| - | - |\n| ${String.raw`C:\new 2\*3`} | c |`))
      .toContain(String.raw`<tr><td>C:\new 2*3</td><td>c</td></tr>`)
    expect(renderMarkdown(`2\\*3\n\n\`\`\`js\nprint("${String.raw`a\nb`}")\n\`\`\``)).toContain(String.raw`a\nb`)
  })

  it('restores transported numeric spaces in otherwise plain card text', () => {
    expect(renderMarkdown('Hello, how are you&#x20;\n\nhello hello???')).toBe(
      '<p>Hello, how are you</p>\n<p>hello hello???</p>',
    )
  })

  it('does not expose transported numeric whitespace entities as visible card text', () => {
    const rendered = renderMarkdown(
      ['Context:', '', '* Cards', '* Node Connections', '  * Connection type', '  * &#x9;', '* Save File'].join('\n'),
    )

    expect(rendered).toBe([
      '<p>Context:</p>',
      '<ul>',
      '<li>Cards</li>',
      '<li>Node Connections',
      '<ul>',
      '<li>Connection type</li>',
      '</ul>',
      '</li>',
      '<li>Save File</li>',
      '</ul>',
    ].join('\n'))
    expect(renderMarkdown('* Before\r\n* &#xA0;\r\n* After')).toBe(
      '<ul>\n<li>Before</li>\n<li>After</li>\n</ul>',
    )
  })

  it('normalizes decimal and hexadecimal character references throughout prose', () => {
    expect(normalizeMarkdownTransport('Tab: &#9; / &#x9;; quote: &#8217;; emoji: &#x1F642;')).toBe(
      'Tab: \t / \t; quote: ’; emoji: 🙂',
    )
    expect(normalizeMarkdownTransport('Invalid: &#0; &#xD800; &#x110000;')).toBe(
      'Invalid: � � �',
    )
  })

  it('preserves numeric character references inside inline and fenced code', () => {
    expect(normalizeMarkdownTransport('`&#x9;`\n\n```txt\n&#9;\n```')).toBe(
      '`&#x9;`\n\n```txt\n&#9;\n```',
    )
  })

  it.each([
    ['list signs', '```txt\n\\- a\n\\* b\n\\+ c\n1\\. d\n```'],
    ['list signs behind wavy marks', '~~~\n\\- a\n~~~'],
    ['list signs in a nested list', '* a\n  * b\n\n    ```\n    \\- x &#42;\n    ```'],
    ['list signs in a list with tabs', '1. a\n\n\t```\n\t\\- x &#42;\n\t```'],
    ['signs in code on a line of a list', '* a\n* ```\n  \\- x &#42;\n  ```'],
    ['signs in code on a line of a nested list', '1. - ```\n     \\- x &#42;\n     ```'],
    ['signs in code of a list behind an empty line', '- ```\n\n  \\- x &#42;\n  ```'],
    ['signs in code on a line of a list with tabs', '-\t```\n\t\\- x &#42;\n\t```'],
    ['signs in code in a quote', '> ```\n> \\- x &#42;\n> ```'],
    ['signs in code in a list in a quote', '> - a\n>   ```\n>   \\- x &#42;\n>   ```'],
    ['signs behind a line that starts like a quote', '```\n> a\n\\- x &#42;\n```'],
    ['signs in code in a quote behind open code of a list', '* ```\n> ```\n> \\- x &#42;\n> ```'],
    ['signs behind a line with fewer marks', '````\n```\n\\- x &#42;\n````'],
    ['signs in code behind a list', '* a\n\n```\n\\- x &#42;\n```'],
    ['signs in moved in code behind a list in a quote', '> * a\n\n  ```\n\\- x &#42;\n  ```'],
    ['signs in code on a line of a list with brackets', '1) ```\n   \\- x &#42;\n   ```'],
    ['signs in code in a list with a plus sign', '+ ```\n  \\- x &#42;\n  ```'],
    ['signs in code in a quote in a quote', '> > ```\n> > \\- x &#42;\n> > ```'],
    ['signs in code in a moved in quote', '  > ```\n  > \\- x &#42;\n  > ```'],
    ['signs in code in a quote in a list', '- > ```\n  > \\- x &#42;\n  > ```'],
    ['signs in code of a list in a quote, behind a line that starts like a quote', '> - ```\n>   > a\n>   \\- x &#42;\n>   ```'],
    ['signs in code below an empty item', '-\n  ```\n  \\- x &#42;\n  ```'],
    ['signs in code of a second item with a number', '1. a\n2. ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a numbered list below a heading', '# a\n2) ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a numbered list below a line', '***\n2) ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a numbered list behind an empty line', 'a\n\n2) ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a list below text', 'a\n- ```\n  \\- x &#42;\n  ```\nb\n1. ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a numbered list behind code', '```js\na\n```\n2) ```\n   \\- x &#42;\n   ```'],
    ['signs in code of a numbered list on the line of a list below text', 'a\n- 2) ```\n     \\- x &#42;\n     ```'],
    ['signs in code of a numbered list behind a quote', '> a\n2) ```\n   \\- x &#42;\n   ```'],
    ['signs behind lines with fewer or other marks', '````\n```\n~~~~\n```` a\n\\- x &#42;\n````'],
  ])('leaves code as it is: %s', (_name, markdown) => {
    expect(normalizeMarkdownTransport(markdown)).toBe(markdown)
  })

  it.each([
    ['the end of moved in code in a numbered list', '10. ```js\n    code\n    ```\n\n'],
    ['the end of code in a nested list', '* a\n  * ```js\n    code\n    ```\n'],
    ['the end of code on a line of a list', '* ```js\n  code\n  ```\n'],
    ['a list that ends while its code is open', '* a\n\n    ```\n    code\n\n'],
    ['a quote that ends while its code is open', '> ```\n> code\n'],
    ['an item that ends while the code below its sign is open', '*\n  ```\n  code\n'],
    ['an item with spaces that ends while the code below its sign is open', '*    \n  ```\n  code\n'],
    ['a quote that starts while the code of a list is open', '* ```\n  code\n> '],
    ['a quote in a list that ends while its code is open', '- > ```\n  > code\n\n'],
    ['the end of code in a quote in a list', '- > ```\n  > code\n  > ```\n  > '],
    ['a quote in a quote that ends while its code is open', '> > ```\n> > code\n> '],
    ['an empty item with marks below it that are not moved in enough', '-\n ```\ncode\n ```\n'],
    ['the end of a list in a quote while its code is open', '> - ```\n>   code\n> '],
    ['the end of a list in a quote without a space while its code is open', '>- ```\n>   code\n>  '],
    ['the end of a list behind the code of an inner list', '- a\n  - b\n\n  ```\n'],
    ['a number other than 1 with marks below text', 'a\n2) ```\n   '],
    ['a number other than 1 with marks in a quote below text', 'a\n> 2) ```\n>    '],
    ['three marks around words of a line', '    ```x``` y\n'],
    ['a line of marks with one mark behind them', '    ```a`b\n'],
    ['longer marks at the end of code', '```\ncode\n`````\n'],
  ])('reads text as text behind %s', (_name, before) => {
    expect(neutralizeUnsafeMarkdownLinks(`${before}[a](data:x) \`b\``)).toBe(`${before}\\[a](data:x) \`b\``)
  })

  it.each([
    ['a \\`b\\` c', 'a `b` c'],
    ['`&#96;b` c', '<code>&amp;#96;b</code> c'],
    ['a \\\\`b\\` c', 'a \\<code>b\\</code> c'],
  ])('shows a tick with a backslash as a letter: %s', (markdown, shown) => {
    expect(renderMarkdown(markdown)).toBe(`<p>${shown}</p>`)
  })

  it('leaves an escaped list sign in the code of a nested list and reads the one beside it', () => {
    expect(normalizeMarkdownTransport('- a\n  - b\n    ```\n    \\- x\n    ```\n  \\- c')).toBe('- a\n  - b\n    ```\n    \\- x\n    ```\n  - c')
  })

  it('leaves empty list items in code when the text beside it has a number code', () => {
    expect(normalizeMarkdownTransport('x&#8217;\n\n```\n- \n1. \n```\n\n* a\n* ')).toBe(
      'x’\n\n```\n- \n1. \n```\n\n* a\n* ',
    )
  })

  it.each([
    ['a star', '&#42;a&#42; &#x2A;&#x2a;b&#42;&#42;', '\\*a\\* \\*\\*b\\*\\*', '<p>*a* **b**</p>'],
    ['a heading sign', '&#35; a', '\\# a', '<p># a</p>'],
    ['a tick', '&#96;a&#96;', '\\`a\\`', '<p>`a`</p>'],
    ['a low line', '&#95;a&#95;', '\\_a\\_', '<p>_a_</p>'],
    ['an opening bracket', '&#91;a](https://eido.test)', '\\[a](https://eido.test)', null],
    ['a wave', '&#126;&#126;a&#126;&#126;', '\\~\\~a\\~\\~', '<p>~~a~~</p>'],
    ['an equals sign', '&#61;&#61;a&#61;&#61;', '\\=\\=a\\=\\=', '<p>==a==</p>'],
    ['a bracket', '[a&#93;(https://eido.test)', '[a\\](https://eido.test)', null],
    ['a backslash', 'a &#92;&#42; b', 'a \\\\\\* b', '<p>a \\* b</p>'],
    ['a sign behind a typed backslash', 'a \\\\&#42;b', 'a \\\\\\*b', '<p>a \\*b</p>'],
    ['a letter behind a typed backslash', 'a \\\\&#8217;b', 'a \\\\’b', '<p>a \\’b</p>'],
    ['a line end', 'a&#10;b', 'a\nb', '<p>a b</p>'],
    ['no letter', '&#0; &#xD800; &#xDFFF; &#x110000;', '\ufffd \ufffd \ufffd \ufffd', '<p>\ufffd \ufffd \ufffd \ufffd</p>'],
    ['the letters around the ones that are none', '&#xD7FF;&#xE000;&#x10FFFF;', '\ud7ff\ue000\u{10ffff}', null],
  ])('reads the number code of a sign as a sign that is only shown: %s', (_name, markdown, normal, shown) => {
    expect(normalizeMarkdownTransport(markdown)).toBe(normal)
    if (shown) expect(renderMarkdown(markdown)).toBe(shown)
    expect(normalizeMarkdownTransport(normal)).toBe(normal)
  })

  it.each([
    ['It&#39;s &#34;a&#34;&#44; f&#40;x&#41; &#62; b&#45;c&#46;&#43;&#35;&#33;', 'It\'s "a", f(x) > b-c.+#!'],
    ['A &#38; B', 'A & B'],
    ['&#38;lt; &#38;#42; &#38;&#35;42;', '\\&lt; \\&#42; \\&#42;'],
    ['&#33;[a](https://eido.test/a.png)', '\\![a](https://eido.test/a.png)'],
    ['[a]&#40;https://eido.test)', '[a]\\(https://eido.test)'],
    ['&#32;&#35; a', ' \\# a'],
    ['> &#35; a', '> \\# a'],
    ['- &#62; a', '- \\> a'],
  ])('puts a backslash only in front of signs that would change the text: %s', (markdown, normal) => {
    expect(normalizeMarkdownTransport(markdown)).toBe(normal)
    expect(normalizeMarkdownTransport(normal)).toBe(normal)
  })

  it.each(['&#42; x', 'a\n&#45; x', '&#43; x\n&#43; y', '2&#46; x'])('reads the number code of a list sign in the same way each time: %s', (markdown) => {
    const normal = normalizeMarkdownTransport(markdown)
    expect(normalizeMarkdownTransport(normal)).toBe(normal)
  })

  it('leaves a number code that the user typed', () => {
    const typed = 'a \\&#42; and \\&#x7C; and \\\\\\&#10; b'
    expect(normalizeMarkdownTransport(typed)).toBe(typed)
    expect(renderMarkdown(typed)).toBe('<p>a &amp;#42; and &amp;#x7C; and \\&amp;#10; b</p>')
  })

  it.each([
    ['a bar', 'a &#124; b', 'a | b'],
    ['a line end', 'a&#10;b', 'a b'],
    ['an old line end', 'a&#xD;b', 'a b'],
    ['a line end behind a backslash', 'a\\\\&#10;b', 'a\\ b'],
  ])('keeps every column of a table with the number code of %s', (_name, cell, shown) => {
    const html = renderMarkdown(`| p | q |\n| - | - |\n| ${cell} | last |\n| c | d |`)
    expect(html).toContain(`<tr><td>${shown}</td><td>last</td></tr>`)
    expect(html).toContain('<tr><td>c</td><td>d</td></tr>')
  })

  it('removes a list item that holds only number codes of spaces', () => {
    expect(normalizeMarkdownTransport('* a\n* &#x9;\n1. &#160; &#32;\n* &#xa0;\n* &#x20;b')).toBe('* a\n\n\n\n* b')
  })

  it('preserves explicit user-authored line breaks inside a paragraph', () => {
    expect(renderMarkdown('First line  \nSecond line\n\nThird line')).toBe(
      '<p>First line<br />Second line</p>\n<p>Third line</p>',
    )
  })

  it('keeps ordinary Markdown soft breaks as spaces', () => {
    expect(renderMarkdown('First soft line\nSecond soft line')).toBe(
      '<p>First soft line Second soft line</p>',
    )
  })

  it('restores escaped list markers from the same rich-text transport', () => {
    expect(
      renderMarkdown(['### Requirements', '\\- First requirement', '\\- Second requirement', '1\\. First concept'].join('\n')),
    ).toBe(
      '<h3>Requirements</h3>\n<ul>\n<li>First requirement</li>\n<li>Second requirement</li>\n</ul>\n<ol>\n<li>First concept</li>\n</ol>',
    )
  })

  it.each([
    ['[a](<https://example.com/x>)', '<a href="https://example.com/x" target="_blank">a</a>'],
    [String.raw`[a](\<https://example.com/x>)`, '<a href="https://example.com/x" target="_blank">a</a>'],
    ['[a](<javascript:run>)', '[a](&lt;javascript:run&gt;)'],
    [String.raw`[a](\<javascript:run>)`, '[a](&lt;javascript:run&gt;)'],
    [String.raw`[a](\<data:x\>)`, '[a](&lt;data:x&gt;)'],
  ])('reads an address in angle brackets without them: %s', (markdown, html) => {
    expect(renderMarkdown(markdown)).toBe(`<p>${html}</p>`)
  })

  it.each([
    ['two items', '\\- a\n\\* b', '- a\n* b'],
    ['items with numbers', '\\+ a\n12\\. b', '+ a\n12. b'],
    ['old line ends', 'R\r\n\\- a\r\n\\- b\r\n', 'R\r\n- a\r\n- b\r\n'],
    ['one item below a line', 'R\n\\* a', 'R\n* a'],
    ['items that are moved in', 'R\n  \\- a\n    \\- b', 'R\n  - a\n    - b'],
    ['items with code', '`x`\n\\- `y`\n1\\. `z`', '`x`\n- `y`\n1. `z`'],
    ['items between empty lines', 'a\n\n\\- b\n\\- c\n\nd', 'a\n\n- b\n- c\n\nd'],
  ])('restores list signs that arrived escaped: %s', (_name, markdown, expected) => {
    expect(normalizeMarkdownTransport(markdown)).toBe(expected)
  })

  it.each([
    ['one line', '\\- a', '<p>- a</p>'],
    ['a number', '1\\. a', '<p>1. a</p>'],
    ['lines of one paragraph', 'Buy  \n\\- milk  \n\\- eggs', '<p>Buy<br />- milk<br />- eggs</p>'],
    ['numbers in one paragraph', 'Do  \n1\\. one  \n2\\. two', '<p>Do<br />1. one<br />2. two</p>'],
    ['lines with a backslash at the end', 'Buy\\\n\\- milk\\\n\\- eggs', '<p>Buy<br />- milk<br />- eggs</p>'],
    ['lines with old line ends', 'Buy  \r\n\\- milk  \r\n\\- eggs', null],
    ['paragraphs', '\\- a\n\n\\* b\n\n1\\. c', '<p>- a</p>\n<p>* b</p>\n<p>1. c</p>'],
    ['a line in a list item', '* a\n  \\- b', '<ul>\n<li>a</li>\n</ul>\n<p>- b</p>'],
    ['a line in a numbered item', '1. a\n   \\- b', '<ol>\n<li>a</li>\n</ol>\n<p>- b</p>'],
    ['a line in a nested list item', '* a\n  * b\n    \\- c', null],
    ['lines in a list item', '* a\n  \\- b  \n  \\- c', null],
    ['a line below a line with a bar', '| a\n\\- b', '<p>| a - b</p>'],
    ['a line above a code block', '\\- a\n\n```\n\\- b\n```', '<p>- a</p>\n<pre><code>\\- b</code></pre>'],
    ['a line directly above a code block', '\\- a\n```\n\\- b\n```', '<p>- a</p>\n<pre><code>\\- b</code></pre>'],
    ['a star directly before a word', 'a \\* b\n\\*c\\* d', '<p>a * b *c* d</p>'],
    ['a space in front', '&#x20;\\- a', null],
  ])('leaves list signs that the user typed: %s', (_name, markdown, shown) => {
    expect(normalizeMarkdownTransport(markdown)).toBe(markdown.replace('&#x20;', ' '))
    if (shown) expect(renderMarkdown(markdown)).toBe(shown)
  })

  it('renders escaped opening brackets as literal brackets without a visible slash', () => {
    expect(
      renderMarkdown(
        'How to read my instructions below: \\[Component]: \\[core gameplay upgrade] - \\[(unit label)]',
      ),
    ).toBe(
      '<p>How to read my instructions below: [Component]: [core gameplay upgrade] - [(unit label)]</p>',
    )
  })

  it('preserves bracket escapes inside code spans', () => {
    expect(renderMarkdown('`\\[literal]`')).toBe('<p><code>\\[literal]</code></p>')
  })

  it('consumes escaped Markdown punctuation in prose without activating it or changing code', () => {
    expect(renderMarkdown('**\\|Explore Context\\|** and \\*literal emphasis\\*')).toBe(
      '<p><strong>|Explore Context|</strong> and *literal emphasis*</p>',
    )
    expect(renderMarkdown('`\\|code\\|`')).toBe('<p><code>\\|code\\|</code></p>')
    expect(renderMarkdown(['```md', '\\|code\\|', '```'].join('\n'))).toBe(
      '<pre><code>\\|code\\|</code></pre>',
    )
    expect(renderMarkdown('\\ordinary text')).toBe('<p>\\ordinary text</p>')
  })

  it.each([
    ['<https://a.test/[x](/b)>', '&lt;<a href="https://a.test/" target="_blank">https://a.test/</a><a href="/b" target="_blank">x</a>&gt;'],
    ['<https://a.test/`c`>', '&lt;<a href="https://a.test/" target="_blank">https://a.test/</a><code>c</code>&gt;'],
    ['<https://a.test/a_b_c>', '<a href="https://a.test/a_b_c" target="_blank">https://a.test/a_b_c</a>'],
    ['<https://a.test/(x)>', '<a href="https://a.test/(x)" target="_blank">https://a.test/(x)</a>'],
    ['<https://a.test/?a=1&b=2>', '&lt;<a href="https://a.test/?a=1&amp;b=2" target="_blank">https://a.test/?a=1&amp;b=2</a>&gt;'],
  ])('reads an address between angle brackets in %s', (text, html) => {
    expect(renderMarkdown(text)).toBe(`<p>${html}</p>`)
  })

  it.each([
    '2 * 3 * 4 = 24',
    '3 *4 * 5',
    '3 * 4* 5',
    'a _ b _ c',
    'a _b _ c',
    'a _ b_ c',
    '2 ** 3 ** 4',
    'a __ b __ c',
  ])('shows signs with a space beside them as they are: %s', (text) => {
    expect(renderMarkdown(text)).toBe(`<p>${text}</p>`)
  })

  it.each([
    'open my_file_name.ts now',
    'MAX_RETRY_COUNT',
    'a__b__c',
    'x_1_2_',
    'привет_мир_да',
    'नमस्ते_दुनिया_है',
    '日本_語_x',
    'f_(x)_',
    '_(x)_f',
    '1_2_3',
    'नमस्ते_दुनिया_',
    'f__(x)__',
    '__(x)__f',
  ])('shows underscores inside or beside a word as they are: %s', (text) => {
    expect(renderMarkdown(text)).toBe(`<p>${text}</p>`)
  })

  it.each([
    ['_word_ and __word__', '<em>word</em> and <strong>word</strong>'],
    ['(_word_), _é_.', '(<em>word</em>), <em>é</em>.'],
    ['_a_b_', '<em>a_b</em>'],
    ['_a__b_ and __a__b__', '<em>a__b</em> and <strong>a__b</strong>'],
    ['__my_func__ or __init__()', '<strong>my_func</strong> or <strong>init</strong>()'],
    ['___x___', '<em><strong>x</strong></em>'],
    ['**a_b_c** and a*b*c', '<strong>a_b_c</strong> and a<em>b</em>c'],
    ['==a_b_c== and ~~a_b_c~~', '<mark>a_b_c</mark> and <del>a_b_c</del>'],
    ['[a_b_c](https://eido.test/a_b_c)_d_', '<a href="https://eido.test/a_b_c" target="_blank">a_b_c</a><em>d</em>'],
    ['`a_b_c`_d_', '<code>a_b_c</code><em>d</em>'],
    [String.raw`\_a_b_c`, '_a_b_c'],
    ['&#95;a_b_c', '_a_b_c'],
    [String.raw`\&#95;a`, '&amp;#95;a'],
  ])('keeps the underscores of a word in %s', (text, html) => {
    expect(renderMarkdown(text)).toBe(`<p>${html}</p>`)
  })

  it('shows underscores inside a word as they are in lists, headings and tables', () => {
    expect(renderMarkdown('- a_b_c\n\n# a_b_c\n\n| a_b_c | _d_ |\n| - | - |\n| a_b_c | d |')).not.toContain('<em>b</em>')
    expect(renderMarkdown('| a_b_c | _d_ |\n| - | - |\n| e_f_g | d |'))
      .toMatch(/<th scope="col">a_b_c<\/th><th scope="col"><em>d<\/em><\/th>.*<td>e_f_g<\/td>/s)
  })

  it('formats words behind a loose sign and keeps bold that ends in a space', () => {
    expect(renderMarkdown('2 * 3 *four* and __five__ and **Note: **six')).toBe(
      '<p>2 * 3 <em>four</em> and <strong>five</strong> and <strong>Note: </strong>six</p>',
    )
  })

  it('renders rich block forms as one byte-stable document', () => {
    const markdown = [
      '# Heading',
      '',
      'A paragraph with a [link](https://eido.test/path).',
      '',
      '- Alpha',
      '- Beta',
      '',
      '1. One',
      '2. Two',
      '',
      '| Name | Score |',
      '| --- | --- |',
      '| Ada | 10 |',
      '',
      '```ts',
      'const answer = 42',
      '```',
    ].join('\n')
    const expected = [
      '<h1>Heading</h1>',
      '<p>A paragraph with a <a href="https://eido.test/path" target="_blank">link</a>.</p>',
      '<ul>',
      '<li>Alpha</li>',
      '<li>Beta</li>',
      '</ul>',
      '<ol>',
      '<li>One</li>',
      '<li>Two</li>',
      '</ol>',
      '<table>',
      '<thead><tr><th scope="col">Name</th><th scope="col">Score</th></tr></thead>',
      '<tbody>',
      '<tr><td>Ada</td><td>10</td></tr>',
      '</tbody>',
      '</table>',
      '<pre><code>const answer = 42</code></pre>',
    ].join('\n')

    expect(renderMarkdown(markdown)).toBe(expected)
  })

  it('keeps escaped dividers in their own cell without losing later values', () => {
    const table = renderMarkdown('| Stop | Title | Minutes |\n| --- | :---: | ---: |\n| 1 | Then \\| now | 15 |')
    expect(table).toContain('<td data-align="center">Then | now</td><td data-align="right">15</td>')
    expect(renderMarkdown('A | B\n--- | ---\n1 | a\\|')).toContain('<td>1</td><td>a|</td>')
  })

  it('renders markdown pipe tables', () => {
    expect(
      renderMarkdown([
        '| Name | Score |',
        '| --- | ---: |',
        '| Ada | 10 |',
        '| Linus | 7 |',
      ].join('\n')),
    ).toBe(
      [
        '<table>',
        '<thead><tr><th scope="col">Name</th><th scope="col" data-align="right">Score</th></tr></thead>',
        '<tbody>',
        '<tr><td>Ada</td><td data-align="right">10</td></tr>',
        '<tr><td>Linus</td><td data-align="right">7</td></tr>',
        '</tbody>',
        '</table>',
      ].join('\n'),
    )
  })

  it('renders a table whose separator has one dash for each column', () => {
    const table = renderMarkdown('| A | B |\n| - | :-: |\n| 1 | 2 |')
    expect(table).toContain('<td>1</td><td data-align="center">2</td>')
    expect(renderMarkdown('A | B\n- | -')).not.toContain('<table>')
  })

  it('keeps table cell markdown escaped and formatted', () => {
    expect(
      renderMarkdown([
        '| Thing | Note |',
        '| --- | --- |',
        '| `<tag>` | **safe** |',
      ].join('\n')),
    ).toContain('<tr><td><code>&lt;tag&gt;</code></td><td><strong>safe</strong></td></tr>')
  })

  it('renders restrained highlight marks inline', () => {
    expect(renderMarkdown('This is ==important== now.')).toContain('This is <mark>important</mark> now.')
  })

  it('keeps loose ordered lists in one list so numbering continues', () => {
    expect(renderMarkdown(['1. Alpha', '', '2. Beta', '', '3. Gamma'].join('\n'))).toBe(
      ['<ol>', '<li>Alpha</li>', '<li>Beta</li>', '<li>Gamma</li>', '</ol>'].join('\n'),
    )
  })

  it('preserves nested unordered and ordered list indentation', () => {
    expect(
      renderMarkdown([
        '- Parent',
        '  - Child',
        '    1. Grandchild',
        '- Sibling',
      ].join('\n')),
    ).toBe(
      [
        '<ul>',
        '<li>Parent',
        '<ul>',
        '<li>Child',
        '<ol>',
        '<li>Grandchild</li>',
        '</ol>',
        '</li>',
        '</ul>',
        '</li>',
        '<li>Sibling</li>',
        '</ul>',
      ].join('\n'),
    )
  })

  it('keeps every item of a list nested too deeply to draw', () => {
    const nested = (levels: number) => renderMarkdown(Array.from({ length: levels }, (_, level) => `${'\t'.repeat(level)}- a`).join('\n'))
    expect(nested(100).match(/<ul>/g)).toHaveLength(100)
    expect(nested(400).match(/<ul>/g)).toHaveLength(100)
    expect(nested(400).match(/<li>/g)).toHaveLength(400)
  })

  it('escapes highlighted text before rendering the mark', () => {
    expect(renderMarkdown('Keep ==<script>alert(1)</script>== safe.')).toContain(
      '<mark>&lt;script&gt;alert(1)&lt;/script&gt;</mark>',
    )
  })

  it('turns a pasted bare URL into a link, keeping its underscores out of italics', () => {
    expect(renderMarkdown('see https://eido.test/?idea=idea_1&card=note_2&x=1 now')).toBe(
      '<p>see <a href="https://eido.test/?idea=idea_1&amp;card=note_2&amp;x=1" target="_blank">https://eido.test/?idea=idea_1&amp;card=note_2&amp;x=1</a> now</p>',
    )
  })

  it('leaves trailing punctuation outside an autolinked URL', () => {
    expect(renderMarkdown('Go to https://eido.test/board. Then rest.')).toContain(
      '<a href="https://eido.test/board" target="_blank">https://eido.test/board</a>.',
    )
  })

  it('links a Markdown autolink to the address inside the angles, and nothing more', () => {
    expect(renderMarkdown('Docs at <https://eido.test/board> today')).toBe(
      '<p>Docs at <a href="https://eido.test/board" target="_blank">https://eido.test/board</a> today</p>',
    )
  })

  it('does not autolink URLs inside code spans', () => {
    expect(renderMarkdown('`https://eido.test/raw`')).toBe('<p><code>https://eido.test/raw</code></p>')
  })

  it('reads a link whose punctuation the editor escaped as one link', () => {
    const escaped = '[https://eido.test/w?v\\=1\\&pp\\=2](https://eido.test/w?v=1\\&pp=2)'
    expect(renderMarkdown(escaped)).toBe(
      '<p><a href="https://eido.test/w?v=1&amp;pp=2" target="_blank">' +
      'https://eido.test/w?v=1&amp;pp=2</a></p>',
    )
  })

  it('autolinks a bare URL whose punctuation the editor escaped', () => {
    expect(renderMarkdown('see https://eido.test/w?v\\=1\\&pp\\=2 ok')).toBe(
      '<p>see <a href="https://eido.test/w?v=1&amp;pp=2" target="_blank">' +
      'https://eido.test/w?v=1&amp;pp=2</a> ok</p>',
    )
  })

  it('keeps markdown links intact and formats their text', () => {
    expect(renderMarkdown('[**bold** name](https://eido.test/x)')).toBe(
      '<p><a href="https://eido.test/x" target="_blank"><strong>bold</strong> name</a></p>',
    )
  })

  it('renders safe path destinations while leaving unsafe schemes as literal Markdown', () => {
    expect(renderMarkdown('[Board.tsx (line 1562)](/Users/example/Projects/eido/src/canvas/Board.tsx:1562)')).toBe(
      '<p><a href="/Users/example/Projects/eido/src/canvas/Board.tsx:1562" target="_blank">Board.tsx (line 1562)</a></p>',
    )
    expect(renderMarkdown('[Do not open](javascript:alert(1))')).toBe(
      '<p>[Do not open](javascript:alert(1))</p>',
    )
    expect(renderMarkdown('[Encoded](javascript&#x3A;alert(1))')).toBe(
      '<p>[Encoded](javascript:alert(1))</p>',
    )
    expect(renderMarkdown('[Function](https://example.com/Function_(mathematics))')).toBe(
      '<p><a href="https://example.com/Function_(mathematics)" target="_blank">Function</a></p>',
    )
  })

  it('classifies only safe, browser-ready destinations as direct pasted links', () => {
    expect(isDirectMarkdownHref('https://example.com')).toBe(true)
    expect(isDirectMarkdownHref('mailto:hello@example.com')).toBe(true)
    expect(isDirectMarkdownHref('/Users/example/Projects/eido/README.md')).toBe(true)
    expect(isDirectMarkdownHref('www.example.com')).toBe(false)
    expect(isDirectMarkdownHref('javascript:alert(1)')).toBe(false)
    expect(isDirectMarkdownHref('javascript&#x3A;alert(1)')).toBe(false)
    expect(isDirectMarkdownHref('https://example.com/has a space')).toBe(false)
  })

  it('neutralizes unsafe stored links before they enter the rich editor', () => {
    const markdown = [
      '[Safe](https://example.com) [Unsafe](javascript:alert(1))',
      '`[Inline](javascript:alert(2))`',
      '~~~md',
      '[Fenced](javascript:alert(3))',
      '~~~',
    ].join('\n')
    const neutralized = neutralizeUnsafeMarkdownLinks(markdown)
    expect(neutralized).toBe(
      [
        '[Safe](https://example.com) \\[Unsafe](javascript:alert(1))',
        '`[Inline](javascript:alert(2))`',
        '~~~md',
        '[Fenced](javascript:alert(3))',
        '~~~',
      ].join('\n'),
    )
    expect(neutralizeUnsafeMarkdownLinks(neutralized)).toBe(neutralized)
  })

  it.each([
    ['spaces', '    '],
    ['a tab', '\t'],
  ])('changes links beside code in a nested list, but not in the code: indented with %s', (_name, indent) => {
    const list = (outside: string, inside: string) => [
      '* a',
      `  * ${outside}`,
      '',
      `${indent}\`\`\`md`,
      `${indent}${inside}`,
      `${indent}\`\`\``,
      '',
      `  * ${outside} and [real](https://eido.test/a_b)`,
    ].join('\n')
    const unsafe = '[x](javascript:run)'

    expect(neutralizeUnsafeMarkdownLinks(list(unsafe, unsafe))).toBe(list(`\\${unsafe}`, unsafe))
    expect(restoreEncodedLetters(list('&#x62;', '&#x62;'))).toBe(list('b', '&#x62;'))
    expect(linkLocalFiles(list('[x](a.md)', '[x](a.md)'))).toBe(list('[x](#ai-file=a.md)', '[x](a.md)'))
    expect(renderMarkdown(list('b', unsafe))).toContain('<a href="https://eido.test/a_b" target="_blank">real</a>')
  })

  it.each([
    ['a letter after bold', '**a:**&#x62;c', '**a:**bc'],
    ['a Korean letter after bold', '**\uAC00(b)**&#xB294; &#xC88B;**(c)**', '**\uAC00(b)**\uB294 \uC88B**(c)**'],
    ['an emoji', '**a:**&#x1F600;', '**a:**\u{1F600}'],
    ['a letter after a typed backslash', '\\\\&#x62;', '\\\\b'],
    ['a typed code', '\\&#x62; and \\\\\\&#x62;', '\\&#x62; and \\\\\\&#x62;'],
    ['a space', '&#x20;a&#xA0;&#x9;', '&#x20;a&#xA0;&#x9;'],
    ['code', '`&#x62;`\n\n```\n&#x62;\n```', '`&#x62;`\n\n```\n&#x62;\n```'],
    ['a number that is no letter', '&#x110000;', '&#x110000;'],
  ])('restores only letters that the editor encoded: %s', (_name, markdown, expected) => {
    expect(restoreEncodedLetters(markdown)).toBe(expected)
  })

  it('draws the empty paragraphs a writer typed instead of collapsing them', () => {
    expect(renderMarkdown('First\n\nSecond')).toBe('<p>First</p>\n<p>Second</p>')
    expect(renderMarkdown('First\n\n\n\nSecond')).toBe(
      '<p>First</p>\n<p><br /></p>\n<p>Second</p>',
    )
    expect(renderMarkdown('First\n\n\n\n\n\nSecond')).toBe(
      '<p>First</p>\n<p><br /></p>\n<p><br /></p>\n<p>Second</p>',
    )
    expect(renderMarkdown('Only line\n\n\n\n')).toBe(
      '<p>Only line</p>\n<p><br /></p>\n<p><br /></p>',
    )
    expect(renderMarkdown('# Heading\n\n\n\n- item')).toBe(
      '<h1>Heading</h1>\n<p><br /></p>\n<ul>\n<li>item</li>\n</ul>',
    )
    expect(renderMarkdown('```txt\na\n\n\n\nb\n```')).toBe(
      '<pre><code>a\n\n\n\nb</code></pre>',
    )
  })

  it('escapes quotes so URLs cannot break out of link attributes', () => {
    expect(renderMarkdown('say "hi" at https://eido.test/a"onmouseover="alert(1)')).not.toContain('onmouseover="alert(1)"')
  })
})

describe('links to files on this computer', () => {
  it('routes readable local files to the preview and leaves everything else alone', () => {
    for (const target of ['report.html', '/tmp/My (final) report.md', 'file:///tmp/a.pdf', 'C:\\\\work\\\\plan.md', 'src/app.ts:12']) {
      const linked = linkLocalFiles(`See [it](<${target}>).`)
      expect(linked, target).toMatch(/^See \[it\]\(#ai-file=[^()]+\)\.$/)
      const href = /\((#[^)]+)\)/.exec(linked)![1]
      expect(localFileTarget(href)).toBeTruthy()
    }
    for (const source of ['[site](https://example.org/a.html)', '[site](//example.org/a.html)', '![image](a.png)', '`[code](a.md)`', '[jump](#a.md)', '[mail](mailto:a@b.md)', '[folder](src/)']) {
      expect(linkLocalFiles(source), source).toBe(source)
    }
    expect(linkLocalFiles('[odd](\ud800.md)')).toBe('[odd](\ud800.md)')
    expect(localFileTarget('https://example.org')).toBeUndefined()
    expect(localFileTarget('#ai-file=%E0%A4%A')).toBeUndefined()
  })
})

describe('the lines that are code', () => {
  it.each([
    ['a plus sign directly below text', 'a\n+ ~~~\n  x', 'a\n     \n   '],
    ['a number with a bracket directly below text', 'a\n1) ~~~\n   x', 'a\n      \n    '],
    ['a quote sign that is moved in by 3 spaces', '   > ~~~\n> x', '        \n   '],
    ['a list number with 9 digits', '123456789. ~~~\n           x', '              \n            '],
    ['a list sign alone directly below text', 'a\n*\n  ~~~\nx', 'a\n*\n     \n '],
  ])('follow %s', (_name, markdown, prose) => {
    expect(markdownProseOnly(markdown)).toBe(prose)
  })

  it.each([
    ['a quote sign that is moved in by 4 spaces', '    > ~~~\nx'],
    ['a list number with 10 digits', '1234567890. ~~~\nx'],
    ['a list number other than 1 directly below text', 'a\n2. ~~~\n   x'],
  ])('do not start after %s', (_name, markdown) => {
    expect(markdownProseOnly(markdown)).toBe(markdown)
  })
})

describe('long repeated text', () => {
  const run = (text: string, length = 60_000) => text.repeat(length / text.length)

  it.each<[string, (markdown: string) => string, string]>([
    ['blank lines', renderMarkdown, `a${run('\n')}`],
    ['backslashes beside an escaped line break', normalizeMarkdownTransport, `\\n&#32;${run('\\')}`],
    ['backslashes beside an escaped star', normalizeMarkdownTransport, `\\n\\*${run('\\')}x`],
    ['backslashes before text', renderMarkdown, `${run('\\')}x`],
    ['spaces inside a paragraph', renderMarkdown, `a\na${run(' ')}x`],
    ['spaces inside a list item', renderMarkdown, `- a${run(' ')}x`],
    ['spaces inside a list item after a blank line', renderMarkdown, `- a\n\n- b${run(' ')}x`],
    ['spaces inside a table cell', renderMarkdown, `a|b\n---|---\na|${run(' ')}b`],
    ['spaces after a heading mark', renderMarkdown, `#${run(' ')}x\ry`],
    ['spaces after a list mark', renderMarkdown, `-${run(' ')}x\ry`],
    ['opening brackets', renderMarkdown, run('[')],
    ['opening brackets beside local files', linkLocalFiles, run('[')],
    ['code marks before text', linkLocalFiles, `a${run('`', 10_000)}${run('x', 10_000)}`],
    ['backslashes before letters from the editor', restoreEncodedLetters, run('\\')],
    ['a long row of code marks with one behind it', neutralizeUnsafeMarkdownLinks, `${run('`', 150_000)} \``],
    ['blank lines between list items', renderMarkdown, `- a${run('\n')}- b`],
    ['a wide table with short rows', renderMarkdown, `${run('a|', 4_000)}\n${run('---|', 8_000)}\n${run('a|b\n', 12_000)}`],
  ])('reads %s without stalling', (_name, read, markdown) => {
    const start = performance.now()
    read(markdown)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('fills short table rows until the empty cells outgrow the text', () => {
    const cells = (rows: number) => renderMarkdown(`${run('a|', 400)}\n${run('---|', 800)}\n${run('a|b\n', rows * 4)}`).match(/<td>/g)?.length
    expect(cells(3)).toBe(600)
    expect(cells(1_000)).toBe(101 * 200 + 899 * 2)
  })

  it('renders a list too long to pass as arguments', () => {
    expect(renderMarkdown(run('- a\n', 600_000)).match(/<li>/g)).toHaveLength(150_000)
    expect(renderMarkdown(run('- a\n1. b\n', 1_350_000)).match(/<li>/g)).toHaveLength(300_000)
  })

  it('pairs code marks as the longest run that closes', () => {
    const lines = ['a']
    for (let index = 0; index < 3 ** 7; index += 1) lines.push(...['`', 'x', '\r'].map(next => lines[index] + next))
    for (const line of lines) {
      expect(rewriteMarkdownProse(line, prose => prose, code => `<${code}>`)).toBe(line.replace(/(`+)(.*?)\1/g, '<$&>'))
    }
  })

  it('finds a link after brackets that lead nowhere', () => {
    expect(linkLocalFiles('[a [b] [c [d](e.md)')).toBe('[a [b] [c [d](#ai-file=e.md)')
    expect(renderMarkdown('[a](b[c)[d](https://eido.test)')).toContain('>d</a>')
  })

  it('keeps stray null characters from repeating without end', () => {
    expect(renderMarkdown('`\u00000\u0000`')).toBe('<p><code>\ufffd0\ufffd</code></p>')
    expect(linkLocalFiles('`x` \u00000\u0000 \u00005\u0000')).toBe('`x` \ufffd0\ufffd \ufffd5\ufffd')
  })
})
