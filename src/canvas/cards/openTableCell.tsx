import {
  $isTableNode,
  addExportVisitor$,
  addTableCellEditorChild$,
  exportLexicalTreeToMdast,
  exportVisitors$,
  markdownShortcutPlugin,
  realmPlugin,
  rootEditor$,
  tableCellEditorChildren$,
  useCellValue,
  type LexicalExportVisitor,
  type TableNode,
} from '@mdxeditor/editor'
import {
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK,
} from '@lexical/markdown'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
import {
  $getRoot,
  SKIP_DOM_SELECTION_TAG,
  getNearestEditorFromDOMNode,
} from 'lexical'
import { useEffect } from 'react'
import { cursorInFields, editorField } from './editorCursor'

type MdastTable = ReturnType<TableNode['getMdastNode']>

const cellSelector = ':is(td, th):not([data-tool-cell])'
const cellFieldSelector = `${cellSelector} [contenteditable="true"]`

export function openCellField(container: HTMLElement | null): HTMLElement | null {
  const active = container?.ownerDocument.activeElement
  return active instanceof HTMLElement && container!.contains(active) && active.matches(cellFieldSelector) ? active : null
}

function withOpenCell(
  table: MdastTable,
  tableElement: HTMLElement | null,
  exportCell: (field: HTMLElement) => MdastTable['children'][number]['children'][number]['children'],
): MdastTable {
  const field = openCellField(tableElement)
  if (!field) return table
  const cellElement = field.closest('td, th')!
  const rowElement = cellElement.parentElement!
  const rowIndex = [...rowElement.parentElement!.children].indexOf(rowElement)
  const columnIndex = [...rowElement.querySelectorAll(cellSelector)].indexOf(cellElement)
  return {
    ...table,
    children: table.children.map((row, index) => index !== rowIndex ? row : {
      ...row,
      children: row.children.map((cell, column) => (
        column === columnIndex ? { ...cell, children: exportCell(field) } : cell
      )),
    }),
  }
}

export function tableCellCursor(container: HTMLElement | null): (() => void) | undefined {
  const openField = openCellField(container)
  return openField ? cursorInFields(
    openField,
    () => [...container!.querySelectorAll<HTMLElement>(cellFieldSelector)],
    editorField,
  ) : undefined
}

export const openTableCellPlugin = realmPlugin({
  init(realm) {
    function OpenTableCell() {
      const [cell] = useLexicalComposerContext()
      const note = useCellValue(rootEditor$)!
      useEffect(() => cell.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
        if (dirtyElements.size + dirtyLeaves.size === 0 || !openCellField(note.getRootElement())) return
        note.update(() => { $getRoot().markDirty() }, {
          discrete: true,
          tag: SKIP_DOM_SELECTION_TAG,
        })
      }), [cell, note])
      return null
    }
    const tableVisitor: LexicalExportVisitor<TableNode, MdastTable> = {
      priority: 1,
      testLexicalNode: $isTableNode,
      visitLexicalNode({ actions, mdastParent, lexicalNode }) {
        const element = realm.getValue(rootEditor$)?.getElementByKey(lexicalNode.getKey()) ?? null
        actions.appendToParent(mdastParent, withOpenCell(lexicalNode.getMdastNode(), element, (field) => (
          getNearestEditorFromDOMNode(field)!.getEditorState().read(() => {
            const { children } = exportLexicalTreeToMdast({
              root: $getRoot(),
              visitors: realm.getValue(exportVisitors$),
              jsxComponentDescriptors: [],
              jsxIsAvailable: false,
              addImportStatements: false,
            })
            const paragraph = children.find(({ type }) => type === 'paragraph')
            return paragraph && 'children' in paragraph ? paragraph.children as never : []
          })
        )))
      },
    }
    realm.pubIn({
      [addTableCellEditorChild$]: OpenTableCell,
      [addExportVisitor$]: tableVisitor,
    })
  },
})

const cellShortcuts = [
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK,
]

function CellShortcuts() {
  return <MarkdownShortcutPlugin transformers={cellShortcuts} />
}

export const cardShortcutPlugin = realmPlugin({
  init(realm) {
    const cellChildren = realm.getValue(tableCellEditorChildren$)
    markdownShortcutPlugin().init?.(realm)
    realm.pub(tableCellEditorChildren$, [...cellChildren, CellShortcuts])
  },
})
