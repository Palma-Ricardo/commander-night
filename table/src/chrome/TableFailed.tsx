// Shown when the table cannot start. The rest of the page goes on working behind it.

import type { StartFailure } from '../render/world3d/load';

const SENTENCE: Record<StartFailure, string> = {
  download: "Couldn't download the 3D table. Reloading usually fixes this.",
  unsupported: "This browser can't draw the table: it needs WebGL 2 or WebGPU.",
  start: "The table couldn't start.",
};

export function TableFailed({ cause }: { cause: StartFailure }): React.JSX.Element {
  return (
    <div className="fatal-screen table-failed" role="alert">
      <p>{SENTENCE[cause]}</p>
      <div className="fatal-actions">
        <button onClick={() => location.reload()}>Reload</button>
      </div>
    </div>
  );
}
