import { addToMarkdownExtension$, realmPlugin, syntaxExtensions$ } from '@mdxeditor/editor'

declare module 'mdast-util-to-markdown' {
  interface ConstructNameMap { highlight: 'highlight' }
}

const angle = '<'.charCodeAt(0)

const letters = new Set(['<', '=', '&'])

export const signsAsLettersPlugin = realmPlugin({
  init(realm) {
    realm.pub(
      syntaxExtensions$,
      realm.getValue(syntaxExtensions$).filter(({ text }) => !text?.[angle]),
    )
    realm.pub(addToMarkdownExtension$, {
      handlers: {
        root: (node, _parent, state, info) => {
          state.unsafe = [
            ...state.unsafe.filter(({ character }) => !letters.has(character)),
            { before: '\\(', character: '<', inConstruct: 'destinationRaw' },
            { atBreak: true, character: '=', after: '(?==*[\\t ]*[\\r\\n])' },
            { before: '(?<==)|(?===)', character: '=', inConstruct: 'phrasing' },
            { character: '=', after: '(?<===)|(?==)', inConstruct: 'phrasing' },
            { character: '=', inConstruct: 'highlight', notInConstruct: ['destinationRaw', 'titleQuote'] },
            { character: '&', after: '#?[\\dA-Za-z]+;', inConstruct: ['phrasing', 'codeFencedLangGraveAccent', 'codeFencedMetaGraveAccent'] },
          ]
          return state.containerFlow(node, info)
        },
      },
    })
  },
})
