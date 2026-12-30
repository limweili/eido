import { addToMarkdownExtension$, realmPlugin, syntaxExtensions$ } from '@mdxeditor/editor'

const angle = '<'.charCodeAt(0)

const letters = new Set(['<'])

const signsThatFormat = [
  { before: '\\(', character: '<', inConstruct: 'destinationRaw' },
] as const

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
            ...signsThatFormat,
          ]
          return state.containerFlow(node, info)
        },
      },
    })
  },
})
