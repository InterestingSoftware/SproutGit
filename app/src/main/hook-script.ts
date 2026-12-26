import type { WorkspaceHookShell } from '@sproutgit/types';

/**
 * Turns a hook script into the lines to type into its interactive shell.
 *
 * Unless the terminal stays open, the shell then exits with a non-zero code if
 * any of the script's commands failed, not only the last one. Later commands
 * still run after a failure, unless the script opts into `set -e` or similar.
 */
export function buildHookInput(shell: WorkspaceHookShell, script: string, keepOpen: boolean): string[] {
  const lines = script.split('\n').map(line => line.trimEnd());
  // Nothing reads a keep-open hook's exit code, so leave the user's shell untouched.
  if (keepOpen) return lines;
  return shell === 'pwsh' || shell === 'powershell' ? powershellInput(lines) : posixInput(lines);
}

/**
 * An ERR trap follows the same rules as `set -e`: a failure that the script
 * handles (`if`, `||`, `&&`) doesn't count. The braces make the shell read the
 * whole script before running it, so the traps never see prompt hooks from the
 * user's shell config, which often fail harmlessly.
 *
 * bash runs the trap for a failed function call, but zsh runs it inside the
 * function instead, before knowing whether the function recovers. So a failure
 * inside a function (`funcstack` is set, zsh only) is held as pending, and the
 * DEBUG trap checks the function's own result before the next command.
 */
function posixInput(lines: string[]): string[] {
  return [
    // Interactive zsh treats `#` as a command unless told otherwise.
    '[ -n "$ZSH_VERSION" ] && setopt interactive_comments',
    // Stays 1 if a syntax error stops the block from running at all.
    '__sg_failed=1',
    '{ __sg_failed=0; __sg_pending=0',
    "[ -n \"$ZSH_VERSION\" ] && trap '__sg_code=$?; if [ -z \"${funcstack-}\" ]; then "
      + "if [ $__sg_pending -eq 1 ] && [ $__sg_failed -eq 0 ]; then __sg_failed=$__sg_code; fi; __sg_pending=0; fi' DEBUG",
    "trap '__sg_code=$?; if [ -n \"${funcstack-}\" ]; then __sg_pending=1; "
      + "elif [ $__sg_failed -eq 0 ]; then __sg_failed=$__sg_code; fi' ERR",
    ...lines,
    // The last command's status still counts when the trap skips it (`a && b`).
    'exit $(( __sg_failed ? __sg_failed : $? ))',
    '}',
    'exit $__sg_failed',
  ];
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
