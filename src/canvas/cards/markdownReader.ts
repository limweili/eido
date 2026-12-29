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

const readByTheTableEditor = ['tableRow', 'tableCell'].map((testNode) => ({ testNode }))

export function createMarkdownReader(plugins: readonly RealmPlugin[]): (markdown: string) => boolean {
  const realm = new Realm()
  for (const plugin of [corePlugin({ initialMarkdown: '' }), ...plugins]) plugin.init?.(realm)
  const reading = {
    root: {},
    visitors: [...realm.getValue(importVisitors$), ...readByTheTableEditor]
      .map((visitor) => ({ ...visitor, visitNode: visitOnlyChildren })),
    syntaxExtensions: realm.getValue(syntaxExtensions$),
    mdastExtensions: realm.getValue(mdastExtensions$),
    jsxComponentDescriptors: realm.getValue(jsxComponentDescriptors$),
    directiveDescriptors: realm.getValue(directiveDescriptors$),
    codeBlockEditorDescriptors: realm.getValue(codeBlockEditorDescriptors$),
  }
  return (markdown) => {
    try {
      importMarkdownToLexical({ ...reading, markdown })
      return true
    } catch {
      return false
    }
  }
}
