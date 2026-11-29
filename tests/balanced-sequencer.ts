// The unit suite's vitest sequencer (`test.sequence.sequencer` in
// `vite.config.ts`). It changes only a run with `--shard`, that is, the CI
// `unit-tests` jobs. Every other run keeps vitest's own order.
//
// vitest's own `--shard` gives every shard the same NUMBER of files. A few
// files run for minutes, so a shard that gets two of them ends minutes after
// the others. This sequencer takes the files in `HEAVY_FILES` out of that
// split and puts each one, longest first, into the shard with the least listed
// time so far. The other files keep vitest's own split. Inside a shard, the
// listed files start first, longest first, so that a long file does not start
// late and end the shard late.
//
// The list is a hint: a stale entry makes the split less even, never wrong. A
// listed path that does not exist matches nothing, and a file that is not
// listed keeps vitest's split. To update the list, take the slowest files from
// the `✓ <file> (<n> tests) <ms>ms` lines of a few `unit-tests` CI logs.
import { relative, sep } from 'node:path';

import { BaseSequencer, type TestSpecification } from 'vite-plus/test/node';

/** Test time in seconds: the median of 4 `main` CI runs, rounded to 10 s. */
export const HEAVY_FILES: ReadonlyMap<string, number> = new Map([
  ['tests/unit/scripts/provider-error-cause.test.ts', 380],
  ['tests/unit/scripts/gen-nested-key-coverage.test.ts', 290],
  ['tests/unit/scripts/local-reachability.test.ts', 120],
  ['tests/unit/scripts/gen-update-path-coverage.test.ts', 110],
  ['tests/unit/scripts/provider-secret-mask.test.ts', 110],
  ['tests/unit/scripts/recorded-secrecy-readers-7061.test.ts', 80],
  ['tests/unit/scripts/replaced-delete-deferral.test.ts', 70],
  ['tests/unit/deployment/rollback-executor-command-beside-display.test.ts', 50],
  ['tests/unit/scripts/diagnose-schema-refresh.test.ts', 50],
  ['tests/unit/scripts/gen-nested-key-coverage-cli.test.ts', 50],
]);

interface Heavy {
  readonly spec: TestSpecification;
  readonly path: string;
  readonly seconds: number;
}

export class BalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    // vitest calls `shard()` only when `--shard` is set.
    const { index, count } = this.ctx.config.shard!;
    const heavy = this.heavy(files);
    const listed = new Set(heavy.map((h) => h.spec));
    const bins = Array.from({ length: count }, () => ({
      seconds: 0,
      specs: [] as TestSpecification[],
    }));
    for (const h of heavy) {
      let target = bins[0]!;
      for (const bin of bins) if (bin.seconds < target.seconds) target = bin;
      target.seconds += h.seconds;
      target.specs.push(h.spec);
    }
    const rest = await super.shard(files.filter((spec) => !listed.has(spec)));
    return [...bins[index - 1]!.specs, ...rest];
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    if (!this.ctx.config.shard) return sorted;
    const rank = new Map(this.heavy(files).map((h, i) => [h.spec, i]));
    const last = rank.size;
    // A stable sort that keeps the project order of `BaseSequencer`
    // (`sequence.groupOrder`, then the name) and its order of the other files.
    return sorted.sort(
      (a, b) =>
        a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder ||
        (a.project.name < b.project.name ? -1 : a.project.name > b.project.name ? 1 : 0) ||
        (rank.get(a) ?? last) - (rank.get(b) ?? last)
    );
  }

  /** The listed files, longest first; a tie is broken by path, the same in every job. */
  private heavy(files: readonly TestSpecification[]): Heavy[] {
    const root = this.ctx.config.root;
    const out: Heavy[] = [];
    for (const spec of files) {
      const path = relative(root, spec.moduleId).split(sep).join('/');
      const seconds = HEAVY_FILES.get(path);
      if (seconds !== undefined) out.push({ spec, path, seconds });
    }
    return out.sort(
      (a, b) => b.seconds - a.seconds || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    );
  }
}
