import { applyWorktree, createWorktree, inspectWorktree, removeWorktree } from './worktree.mjs';
import { runShell } from './shell-tool.mjs';

/**
 * Local-AI test-time compute: run up to `attempts` independent isolated worktree attempts,
 * verify each with `verifyCommand`, stop on the first green attempt, and apply its patch cleanly.
 */
export async function runBestOfN({
  folder,
  attempts = 2,
  verifyCommand,
  verifyTimeoutSeconds = 120,
  runAttempt,
  applyWinner = true,
  onStatus,
  signal
}) {
  const total = Math.max(1, Math.min(5, Math.floor(Number(attempts) || 1)));
  if (!verifyCommand || !String(verifyCommand).trim()) {
    throw new Error('Best-of-N requires a verifyCommand (pass --verify or add .gemma/verify.json).');
  }
  if (typeof runAttempt !== 'function') {
    throw new Error('runBestOfN requires a runAttempt callback.');
  }

  const results = [];
  const previousFailures = [];

  for (let attempt = 1; attempt <= total; attempt++) {
    signal?.throwIfAborted();
    onStatus?.(`Best-of-${total}: starting attempt ${attempt}/${total} in an isolated git worktree…`);

    const wt = await createWorktree(folder, { label: `try-${attempt}`, signal });
    let keepWorktree = false;

    try {
      let answer = '';
      let runError = null;
      try {
        answer = await runAttempt({
          attempt,
          total,
          workFolder: wt.workFolder,
          worktree: wt,
          previousFailures: [...previousFailures]
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        runError = err?.message || String(err);
      }

      onStatus?.(`Best-of-${total}: verifying attempt ${attempt}/${total} (${verifyCommand})…`);
      const verification = await runShell(
        { command: verifyCommand, timeout_seconds: verifyTimeoutSeconds },
        { cwd: wt.workFolder, signal }
      );
      const passed = !runError && verification.data.exitCode === 0 && !verification.data.timedOut;
      const inspection = await inspectWorktree(wt.worktreePath, { signal });

      const summary = {
        attempt,
        passed,
        exitCode: verification.data.exitCode,
        timedOut: verification.data.timedOut,
        changedFiles: inspection.changedFiles,
        diffStat: inspection.diffStat,
        runError,
        outputTail: (verification.data.output || '').slice(-1500)
      };
      results.push(summary);

      if (passed) {
        if (applyWinner) {
          const applied = await applyWorktree(wt.repoRoot, wt.worktreePath, { signal });
          if (!applied.ok) {
            keepWorktree = true;
            return {
              ok: true,
              applied: false,
              applyError: applied.error,
              winner: attempt,
              total,
              answer,
              files: applied.files,
              diffStat: inspection.diffStat,
              worktree: wt,
              attempts: results
            };
          }
          onStatus?.(`Best-of-${total}: attempt ${attempt}/${total} passed and applied (${applied.files.length} file(s)).`);
          return {
            ok: true,
            applied: applied.applied,
            winner: attempt,
            total,
            answer,
            files: applied.files,
            diffStat: inspection.diffStat,
            attempts: results
          };
        }

        keepWorktree = true;
        return {
          ok: true,
          applied: false,
          winner: attempt,
          total,
          answer,
          files: inspection.changedFiles,
          diffStat: inspection.diffStat,
          worktree: wt,
          attempts: results
        };
      }

      previousFailures.push({
        attempt,
        exitCode: verification.data.exitCode,
        changedFiles: inspection.changedFiles,
        outputTail: summary.outputTail
      });
      onStatus?.(`Best-of-${total}: attempt ${attempt}/${total} failed verification (exit ${verification.data.exitCode}).`);
    } finally {
      if (!keepWorktree) {
        await removeWorktree(wt.repoRoot, wt.worktreePath, { branch: wt.branch, deleteBranch: true }).catch(() => {});
      }
    }
  }

  return {
    ok: false,
    applied: false,
    winner: null,
    total,
    attempts: results,
    error: `All ${total} attempts failed verification (${verifyCommand}).`
  };
}
