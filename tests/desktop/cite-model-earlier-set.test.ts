/**
 * Local cite model across a pin change: after an app update that pins
 * a newer adapter, engine or base, the set already on disk keeps
 * serving until the pinned one is complete.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ADAPTER,
  ADAPTER_VERSION,
  BASE_MODEL,
  ENGINE_BUILD,
  earlierSet,
  pinnedSet,
  writeAdapterBaseNote,
  type PinnedFile,
  type SetLocations,
} from '../../apps/desktop/src/cite-model/runtime.js';

let root: string;
let loc: SetLocations;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cite-sets-'));
  loc = {
    engineRoot: path.join(root, 'cite-engine'),
    adapterRoot: path.join(root, 'cite-adapter'),
    textModelsDir: path.join(root, 'text-models'),
    platform: 'linux',
  };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A file of the pinned size without writing its bytes. */
function sparse(file: string, bytes: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.closeSync(fs.openSync(file, 'w'));
  fs.truncateSync(file, bytes);
}
function put(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
}
const pinned = (dir: string, pin: PinnedFile): void => sparse(path.join(dir, pin.file), pin.bytes);
const engine = (build: string): string => path.join(loc.engineRoot, build, 'llama', 'llama-server');
const adapterDir = (version: string): string => path.join(loc.adapterRoot, version);

function installPinned(): void {
  put(engine(ENGINE_BUILD));
  pinned(adapterDir(ADAPTER_VERSION), ADAPTER);
  pinned(loc.textModelsDir, BASE_MODEL);
}

describe('cite model sets on disk', () => {
  it('a complete pinned install is the pinned set and leaves nothing earlier', () => {
    installPinned();
    expect(pinnedSet(loc)).toEqual({
      server: engine(ENGINE_BUILD),
      adapter: path.join(adapterDir(ADAPTER_VERSION), ADAPTER.file),
      model: path.join(loc.textModelsDir, BASE_MODEL.file),
    });
    expect(earlierSet(loc)).toBeNull();
  });

  it('nothing installed, or a first download cut short, is no set at all', () => {
    expect(pinnedSet(loc)).toBeNull();
    expect(earlierSet(loc)).toBeNull();
    put(engine(ENGINE_BUILD));
    pinned(adapterDir(ADAPTER_VERSION), ADAPTER);
    expect(pinnedSet(loc)).toBeNull();
    expect(earlierSet(loc)).toBeNull();
  });

  it('an earlier adapter keeps serving on the unchanged engine and base', () => {
    put(engine(ENGINE_BUILD));
    pinned(loc.textModelsDir, BASE_MODEL);
    put(path.join(adapterDir('0'), 'adapter-0.lora.gguf'));
    expect(pinnedSet(loc)).toBeNull();
    expect(earlierSet(loc)).toEqual({
      server: engine(ENGINE_BUILD),
      adapter: path.join(adapterDir('0'), 'adapter-0.lora.gguf'),
      model: path.join(loc.textModelsDir, BASE_MODEL.file),
    });
  });

  it('an earlier engine build keeps serving the unchanged adapter', () => {
    put(engine('b00001'));
    pinned(adapterDir(ADAPTER_VERSION), ADAPTER);
    pinned(loc.textModelsDir, BASE_MODEL);
    expect(earlierSet(loc)?.server).toBe(engine('b00001'));
    expect(earlierSet(loc)?.adapter).toBe(path.join(adapterDir(ADAPTER_VERSION), ADAPTER.file));
  });

  it('stays on the whole earlier set while the new one is only part-way down', () => {
    put(engine('b00001'));
    put(path.join(adapterDir('0'), 'adapter-0.lora.gguf'));
    pinned(loc.textModelsDir, BASE_MODEL);
    // The new adapter has landed; the new engine has not.
    pinned(adapterDir(ADAPTER_VERSION), ADAPTER);
    expect(pinnedSet(loc)).toBeNull();
    expect(earlierSet(loc)).toEqual({
      server: engine('b00001'),
      adapter: path.join(adapterDir('0'), 'adapter-0.lora.gguf'),
      model: path.join(loc.textModelsDir, BASE_MODEL.file),
    });
  });

  it('an earlier adapter loads on the base it was installed with', () => {
    put(engine(ENGINE_BUILD));
    put(path.join(adapterDir('0'), 'adapter-0.lora.gguf'));
    writeAdapterBaseNote(adapterDir('0'), 'older-base.gguf');
    // Its base is gone: not usable, even with the pinned base present.
    pinned(loc.textModelsDir, BASE_MODEL);
    expect(earlierSet(loc)).toBeNull();
    put(path.join(loc.textModelsDir, 'older-base.gguf'));
    expect(earlierSet(loc)?.model).toBe(path.join(loc.textModelsDir, 'older-base.gguf'));
  });

  it('a base note cannot point outside the models folder', () => {
    put(engine(ENGINE_BUILD));
    put(path.join(adapterDir('0'), 'adapter-0.lora.gguf'));
    writeAdapterBaseNote(adapterDir('0'), '../../elsewhere.gguf');
    pinned(loc.textModelsDir, BASE_MODEL);
    expect(earlierSet(loc)?.model).toBe(path.join(loc.textModelsDir, BASE_MODEL.file));
  });

  it('ignores an unfinished adapter download and an engine being unpacked', () => {
    pinned(loc.textModelsDir, BASE_MODEL);
    put(engine(ENGINE_BUILD));
    put(path.join(adapterDir('0'), 'adapter-0.lora.gguf.part'));
    put(path.join(loc.engineRoot, 'b00001.extract', 'llama-server'));
    expect(earlierSet(loc)).toBeNull();
  });
});
