'use client';

import * as React from 'react';
import { WandSparkles } from 'lucide-react';
import { ToolbarButton } from './toolbar';

export function AiWandToolbarButton() {
  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('show-ai-input'));
  };

  return (
    <ToolbarButton tooltip="Ask AI" onClick={handleClick}>
      <WandSparkles className="size-4" />
    </ToolbarButton>
  );
}
