/**
 * `tests/balanced-sequencer.ts` changes how the CI `unit-tests` shards split the
 * files. A wrong split fails no test: a file that is in no shard never runs, and
 * CI stays green. So these cases run the split on the REAL file list (from the
 * `include` and `exclude` globs of `vite.config.ts`), through the sequencer that
 * `vite.config.ts` installs.
 */
import { globSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vite-plus/test';
import { BaseSequencer, type TestSpecification, type Vitest } from 'vite-plus/test/node';

import config from '../../../vite.config.ts';
import { BalancedSequencer, HEAVY_FILES } from '../../balanced-sequencer.js';
import { CONTENDED_CASE_TIMEOUT_MS } from '../../contended-case-timeout.js';

const ROOT = resolve(import.meta.dirname, '../../..');

const PATTERNS = [...config.test!.include!, ...config.test!.typecheck!.include!];
const FILES = globSync(PATTERNS, { cwd: ROOT, exclude: config.test!.exclude! }).sort();

function spec(path: string): TestSpecification {
  return {
    moduleId: join(ROOT, path),
    pool: path.endsWith('.test-d.ts') ? 'typescript' : 'forks',
    project: { name: '', config: { sequence: { groupOrder: 0 }, isolate: true } },
  } as unknown as TestSpecification;
}

function context(shard?: { index: number; count: number }): Vitest {
  return {
    config: { root: ROOT, shard },
    cache: { getTestSpecificationResult: () => undefined },
  } as unknown as Vitest;
}

const relativePath = (s: TestSpecification) => s.moduleId.slice(ROOT.length + 1);

async function shards(
  paths: readonly string[],
  count: number,
  Sequencer: typeof BaseSequencer = BalancedSequencer
): Promise<string[][]> {
  const out: string[][] = [];
  for (let index = 1; index <= count; index++) {
    const specs = await new Sequencer(context({ index, count })).shard(paths.map(spec));
    out.push(specs.map(relativePath));
  }
  return out;
}

/** A fixed shuffle, so that a run cannot pass by chance. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  let seed = 7;
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 48271) % 2147483647;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('tests/balanced-sequencer.ts', () => {
  it('is the sequencer that vite.config.ts installs', () => {
    expect(config.test?.sequence?.sequencer).toBe(BalancedSequencer);
  });

  it('sees the real file list, and the list names files in it', () => {
    // One floor for each shape that the globs match.
    expect(FILES.filter((path) => path.endsWith('.test.ts')).length).toBeGreaterThan(1000);
    expect(FILES.filter((path) => path.endsWith('.test-d.ts')).length).toBeGreaterThan(0);
    // The keys are paths from the repository root. If they were not, no file
    // would match and the split would stay vitest's own.
    expect(FILES.filter((path) => HEAVY_FILES.has(path)).length).toBeGreaterThan(0);
  });

  it('puts every file into exactly one shard, for every shard count', async () => {
    for (const count of [1, 2, 3, 4, 5, 8]) {
      const split = await shards(FILES, count);
      expect(split).toHaveLength(count);
      expect(split.flat().sort()).toEqual(FILES);
    }
  });

  it('computes the same split in every job, whatever order the files come in', async () => {
    const split = await shards(FILES, 4);
    expect(await shards([...FILES].reverse(), 4)).toEqual(split);
    expect(await shards(shuffled(FILES), 4)).toEqual(split);
  });

  it('spreads the listed files by their time, and splits the others as vitest does', async () => {
    const split = await shards(FILES, 4);
    const listed = split.map((paths) => paths.filter((path) => HEAVY_FILES.has(path)));
    const totals = listed.map((paths) =>
      paths.reduce((sum, path) => sum + HEAVY_FILES.get(path)!, 0)
    );
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(
      Math.max(...HEAVY_FILES.values())
    );
    const others = FILES.filter((path) => !HEAVY_FILES.has(path));
    expect(split.map((paths) => paths.filter((path) => !HEAVY_FILES.has(path)))).toEqual(
      await shards(others, 4, BaseSequencer)
    );
  });

  it('starts the listed files first inside a shard, longest first', async () => {
    for (let index = 1; index <= 4; index++) {
      const sequencer = new BalancedSequencer(context({ index, count: 4 }));
      const shard = await sequencer.shard(FILES.map(spec));
      const sorted = (await sequencer.sort(shard)).map(relativePath);
      const head = sorted.filter((path) => HEAVY_FILES.has(path));
      expect(head.length).toBeGreaterThan(0);
      expect(sorted.slice(0, head.length)).toEqual(head);
      const seconds = head.map((path) => HEAVY_FILES.get(path)!);
      expect(seconds).toEqual([...seconds].sort((a, b) => b - a));
    }
  });

  it(
    "keeps vitest's own order for a run without --shard",
    async () => {
      const specs = FILES.map(spec);
      const ours = await new BalancedSequencer(context()).sort(specs);
      const vitest = await new BaseSequencer(context()).sort(specs);
      expect(ours.map((s) => s.moduleId)).toEqual(vitest.map((s) => s.moduleId));
    },
    CONTENDED_CASE_TIMEOUT_MS
  );
});
