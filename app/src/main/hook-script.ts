import type { WorkspaceHookShell } from '@sproutgit/types';
import { buildPowershellLaunch } from './powershell-hook.js';

export type HookInput = {
  /** Lines to type into the hook's interactive shell. */
  lines: string[];
  /** Arguments to start the shell with. */
  args?: string[];
  /** Extra environment variables the shell must be started with. */
  env: Record<string, string>;
};

/**
 * Decides how a hook script is fed to its interactive shell.
 *
 * Unless the terminal stays open, the shell then exits with a non-zero code if
 * any of the script's commands failed, not only the last one. Later commands
 * still run after a failure, unless the script opts into `set -e` or similar.
 */
export function buildHookInput(shell: WorkspaceHookShell, script: string, keepOpen: boolean): HookInput {
  if ((shell === 'pwsh' || shell === 'powershell') && process.platform !== 'win32') {
    return { lines: [], ...buildPowershellLaunch(script, keepOpen) };
  }
  const lines = script.split('\n').map(line => line.trimEnd());
  // Nothing reads a keep-open hook's exit code, so leave the user's shell untouched.
  if (keepOpen) return { lines, env: {} };
  if (shell === 'pwsh' || shell === 'powershell') return { lines: powershellInput(lines), env: {} };
  return {
    // Typing the whole script can hang: macOS terminals only buffer about 1 KB
    // of input. The final `exit` is reached only if a syntax error stops eval.
    lines: ['[ -n "$ZSH_VERSION" ] && setopt interactive_comments; eval "$SPROUTGIT_HOOK_SCRIPT"; exit 1'],
    env: { SPROUTGIT_HOOK_SCRIPT: posixScript(lines) },
  };
}

/**
 * An ERR trap follows the same rules as `set -e`: a failure that the script
 * handles (`if`, `||`, `&&`) doesn't count. The script exits the shell itself,
 * so the traps never see prompt hooks from the user's shell config, which
 * often fail harmlessly.
 *
 * bash runs the trap for a failed function call, but zsh runs it inside the
 * function instead, before knowing whether the function recovers. So a failure
 * inside a function (`funcstack` has changed, zsh only) is held as pending, and
 * the DEBUG trap checks the function's own result before the next command.
 *
 * bash 3.2 doesn't run the trap for a `( )` subshell.
 */
function posixScript(lines: string[]): string {
  const quoted = `'${lines.join('\n').replaceAll("'", "'\\''")}'`;
  return [
    'unset SPROUTGIT_HOOK_SCRIPT',
    // Show what is about to run, as if it had been typed.
    `printf '%s\\n' ${quoted}`,
    // After a syntax error, bash 3.2 (which macOS ships) skips to the next line
    // and carries on. The braces make the error skip this reset to 0.
    '__sg_failed=1; __sg_stack="${funcstack-}"',
    '{ __sg_failed=0; __sg_pending=0',
    "[ -n \"$ZSH_VERSION\" ] && trap '__sg_code=$?; if [ \"${funcstack-}\" = \"$__sg_stack\" ]; then "
      + "if [ $__sg_pending -eq 1 ] && [ $__sg_failed -eq 0 ]; then __sg_failed=$__sg_code; fi; __sg_pending=0; fi' DEBUG",
    "trap '__sg_code=$?; if [ \"${funcstack-}\" != \"$__sg_stack\" ]; then __sg_pending=1; "
      + "elif [ $__sg_failed -eq 0 ]; then __sg_failed=$__sg_code; fi' ERR",
    ...lines,
    // The last command's status still counts when the trap skips it (`a && b`).
    'exit $(( __sg_failed ? __sg_failed : $? ))',
    '}',
  ].join('\n');
}

/**
 * PowerShell has no ERR trap, and `$LASTEXITCODE` ignores cmdlets, so check
 * `$?` in the prompt function, which runs after every top-level statement
 * typed. Inside a block, only the last command's result is visible. Syntax
 * errors don't affect `$?`, so look for those in `$Error`.
 */
function powershellInput(lines: string[]): string[] {
  return [
    '$Error.Clear(); $global:LASTEXITCODE = 0; $global:SgFailed = 0; $global:SgPrompt = $function:prompt; '
      + 'function global:prompt { if ((-not $global:? -or $global:Error[0] -is [System.Management.Automation.ParseException]) -and -not $global:SgFailed) '
      + '{ $global:SgFailed = if ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 } }; & $global:SgPrompt }',
    ...lines,
    'exit $global:SgFailed',
  ];
}
