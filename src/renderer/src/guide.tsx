import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/design-system/tokens/index.css';
import { GuidePage } from '@/app/permission-guide/GuidePage';

/** The page of the small window beside the settings of macOS (`docs/spec/16-permissions.md`). */
const root = document.getElementById('root');
if (root && window.kodaGuide)
  createRoot(root).render(
    <StrictMode>
      <GuidePage bridge={window.kodaGuide} />
    </StrictMode>,
  );
