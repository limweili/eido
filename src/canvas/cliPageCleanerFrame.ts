import { cleanedCliPage } from './cliWorkDocuments'

window.addEventListener('message', ({ data, ports }) => ports[0].postMessage(cleanedCliPage(data)), { once: true })
