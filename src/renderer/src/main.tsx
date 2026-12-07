import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installDevPreviewMockIfNeeded } from './dev/previewMock'

const isPreviewMock = installDevPreviewMockIfNeeded()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App isPreviewMock={isPreviewMock} />
  </StrictMode>
)
