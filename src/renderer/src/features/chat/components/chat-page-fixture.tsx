import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, type DataLayer } from '@/services';
import { RightPanelProvider } from '@/shared/layout';
import { ChatPage } from './ChatPage';

export function renderChatPage(
  layer: DataLayer,
  path: string,
  state?: object,
  shell: ReactNode = null,
) {
  return render(
    <TooltipProvider>
      <DataLayerProvider layer={layer}>
        <RightPanelProvider>
          <MemoryRouter initialEntries={[state ? { pathname: path, state } : path]}>
            <Routes>
              <Route path="/chat/:conversationId" element={<ChatPage />} />
              <Route path="/home" element={<p>Workspace home</p>} />
            </Routes>
          </MemoryRouter>
        </RightPanelProvider>
        {shell}
      </DataLayerProvider>
    </TooltipProvider>,
  );
}
