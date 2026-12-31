import { $createLinkNode, LinkNode } from '@lexical/link'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  addComposerChild$,
  addImportVisitor$,
  addTableCellEditorChild$,
  type MdastImportVisitor,
  realmPlugin,
} from '@mdxeditor/editor'
import { $createTextNode } from 'lexical'
import { useEffect } from 'react'
import { isSafeMarkdownHref, withoutAngleBrackets } from '../../shared/markdown'

type MarkdownNode = Parameters<Exclude<MdastImportVisitor<never>['testNode'], string>>[0]

const isUnsafe = (address: string) => address !== '' && !isSafeMarkdownHref(address)

function showAsLetters(link: LinkNode, format: number) {
  const title = link.getTitle() ? ` "${link.getTitle()}"` : ''
  const address = /^[^<].*\s/.test(link.getURL()) ? `<${link.getURL()}>` : link.getURL()
  const end = $createTextNode(`](${address}${title})`).setFormat(format).toggleUnmergeable()
  for (const part of [$createTextNode('[').setFormat(format), ...link.getChildren(), end]) link.insertBefore(part)
  link.remove()
}

function showSafeLinkOrLetters(link: LinkNode) {
  if (!isUnsafe(link.getURL())) {
    const address = withoutAngleBrackets(link.getURL())
    if (address !== link.getURL()) link.setURL(address)
    return
  }
  const formats = link.getAllTextNodes().map((text) => text.getFormat())
  showAsLetters(link, formats.length ? formats.reduce((shared, format) => shared & format) : 0)
}

const unsafeLinkVisitor: MdastImportVisitor<Extract<MarkdownNode, { type: 'link' }>> = {
  priority: 1,
  testNode: (node) => node.type === 'link' && isUnsafe(node.url),
  visitNode: ({ mdastNode, actions }) => {
    const link = $createLinkNode(mdastNode.url, { title: mdastNode.title })
    actions.addAndStepInto(link)
    showAsLetters(link, actions.getParentFormatting())
  },
}

function UnsafeLinksAsLetters() {
  const [editor] = useLexicalComposerContext()
  useEffect(() => editor.registerNodeTransform(LinkNode, showSafeLinkOrLetters), [editor])
  return null
}

export const safeNoteLinksPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addComposerChild$]: UnsafeLinksAsLetters,
      [addTableCellEditorChild$]: UnsafeLinksAsLetters,
      [addImportVisitor$]: unsafeLinkVisitor,
    })
  },
})
