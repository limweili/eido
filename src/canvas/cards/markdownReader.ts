import {
  Realm,
  codeBlockEditorDescriptors$,
  corePlugin,
  directiveDescriptors$,
  importMarkdownToLexical,
  importVisitors$,
  jsxComponentDescriptors$,
  mdastExtensions$,
  syntaxExtensions$,
  type MdastImportVisitor,
  type RealmPlugin,
} from '@mdxeditor/editor'

declare module '@mdxeditor/editor' {
  export const corePlugin: (params: { initialMarkdown: string }) => RealmPlugin
  export const importMarkdownToLexical: (options: Record<string, unknown>) => void
  export const mdastExtensions$: typeof syntaxExtensions$
}

type Visitor = MdastImportVisitor<never>

const visitOnlyChildren: Visitor['visitNode'] = ({ mdastNode, lexicalParent, actions }) => {
  if ('children' in mdastNode) actions.visitChildren(mdastNode, lexicalParent)
}

type MarkdownBlock = { type: string; children?: unknown[] }

const readByTheTableEditor = ['tableRow', 'tableCell'].map((testNode) => ({ testNode }))

export function createMarkdownReader(plugins: readonly RealmPlugin[]): (markdown: string) => MarkdownBlock[] | undefined {
  const realm = new Realm()
  for (const plugin of [corePlugin({ initialMarkdown: '' }), ...plugins]) plugin.init?.(realm)
  let blocks: MarkdownBlock[] | undefined
  const readRoot = {
    testNode: 'root',
    visitNode: ({ mdastNode, lexicalParent, actions }: Parameters<Visitor['visitNode']>[0]) => {
      blocks = (mdastNode as { children: MarkdownBlock[] }).children
      actions.visitChildren(mdastNode, lexicalParent)
    },
  }
  const reading = {
    root: {},
    visitors: [
      readRoot,
      ...[...realm.getValue(importVisitors$), ...readByTheTableEditor]
        .map((visitor) => ({ ...visitor, visitNode: visitOnlyChildren })),
    ],
    syntaxExtensions: realm.getValue(syntaxExtensions$),
    mdastExtensions: realm.getValue(mdastExtensions$),
    jsxComponentDescriptors: realm.getValue(jsxComponentDescriptors$),
    directiveDescriptors: realm.getValue(directiveDescriptors$),
    codeBlockEditorDescriptors: realm.getValue(codeBlockEditorDescriptors$),
  }
  return (markdown) => {
    try {
      importMarkdownToLexical({ ...reading, markdown })
      return blocks
    } catch {
      return undefined
    }
  }
}
