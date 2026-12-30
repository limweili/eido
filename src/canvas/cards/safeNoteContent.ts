import { addImportVisitor$, realmPlugin, syntaxExtensions$ } from '@mdxeditor/editor'
import { $createTextNode, type ElementNode } from 'lexical'
import { isSafeMarkdownHref } from '../../shared/markdown'

const angle = '<'.charCodeAt(0)

export const safeNoteContentPlugin = realmPlugin({
  init(realm) {
    realm.pub(
      syntaxExtensions$,
      realm.getValue(syntaxExtensions$).filter(({ text }) => !text?.[angle]),
    )
    realm.pub(addImportVisitor$, {
      priority: 1,
      testNode: (node) => node.type === 'link' && node.url !== '' && !isSafeMarkdownHref(node.url),
      visitNode: ({ mdastNode, lexicalParent, actions }) => {
        if (mdastNode.type !== 'link') return
        const addLetters = (letters: string) => {
          (lexicalParent as ElementNode).append($createTextNode(letters).setFormat(actions.getParentFormatting()))
        }
        const title = mdastNode.title ? ` "${mdastNode.title}"` : ''
        addLetters('[')
        actions.visitChildren(mdastNode, lexicalParent)
        addLetters(`](${mdastNode.url}${title})`)
      },
    })
  },
})
