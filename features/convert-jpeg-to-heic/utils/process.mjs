/**
 * Spawn wrappers for external commands. Returns Result instead of throwing.
 * Includes per-command timeout (60s default) to prevent hanging on broken tools.
 */

import { spawn } from 'node:child_process';
import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';

/**
 * Run an external command, capturing stdout and stderr.
 * @param {string} cmd
 * @param {string[]} cmdArgs
 * @param {{ stdio?: string, timeout?: number }} [options]
 * @returns {Promise<Result<{ stdout: string, stderr: string }>>}
 */
export function runCmd(cmd, cmdArgs, { stdio = 'pipe', timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, cmdArgs, { stdio });
    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      p.kill('SIGTERM');
    }, timeout);

    if (p.stdout) p.stdout.on('data', (d) => { stdout += d.toString(); });
    if (p.stderr) p.stderr.on('data', (d) => { stderr += d.toString(); });

    p.on('error', (e) => {
      clearTimeout(timer);
      resolve(Err(makeError(ErrorCode.CMD_FAILED, `${cmd} spawn error: ${e?.message ?? e}`, e)));
    });

    p.on('close', (code) => {
      clearTimeout(timer);
      if (killed) {
        resolve(Err(makeError(ErrorCode.CMD_FAILED, `${cmd} timed out after ${timeout}ms`)));
        return;
      }
      if (code === 0) {
        resolve(Ok({ stdout, stderr }));
      } else {
        resolve(Err(makeError(ErrorCode.CMD_FAILED, `${cmd} exited ${code}\n${stderr || stdout}`)));
      }
    });
  });
}

/**
 * Check if a command exists on PATH.
 * @param {string} cmd
 * @returns {Promise<boolean>}
 */
export function commandExists(cmd) {
  return new Promise((resolve) => {
    const p = spawn(cmd, ['--version'], { stdio: 'ignore' });
    p.on('error', () => resolve(false));
    p.on('close', () => resolve(true));
  });
}
