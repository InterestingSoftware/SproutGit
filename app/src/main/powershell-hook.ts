export type PowershellLaunch = {
  /** Arguments for the `pwsh` executable. */
  args: string[];
  /** Extra environment variables `pwsh` must be started with. */
  env: Record<string, string>;
};

/**
 * Adds a check of `$?` after each top-level statement of the script, so that
 * any failure counts, not only the last. Works from the end of the script, so
 * that the positions of earlier statements stay valid.
 */
const COUNT_FAILURES = [
  '$SgFailed = 0; $LASTEXITCODE = 0; $__text = "$__sg"',
  '$__ends = @($__sg.Ast.EndBlock.Statements | ForEach-Object { $_.Extent.EndOffset })',
  '[array]::Reverse($__ends)',
  'foreach ($__end in $__ends) { $__text = $__text.Insert($__end, '
    + "'; if (-not $? -and -not $global:SgFailed) { $global:SgFailed = if ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 } }') }",
  '$__sg = [scriptblock]::Create($__text)',
].join('; ');

/**
 * Starts PowerShell with a hook script on macOS and Linux, instead of typing
 * the script into it.
 *
 * Typing hangs there. While PowerShell starts, or runs another program, the
 * terminal turns each typed Enter (CR) into LF. PowerShell doesn't take LF as
 * Enter, so it joins the lines, never runs them and never reaches `exit`.
 *
 * The script runs in the global scope, so a keep-open terminal still has its
 * variables afterwards.
 */
export function buildPowershellLaunch(script: string, keepOpen: boolean): PowershellLaunch {
  const command = [
    '$__sg = $env:SPROUTGIT_HOOK_SCRIPT; Remove-Item Env:SPROUTGIT_HOOK_SCRIPT',
    // Show what is about to run, as if it had been typed.
    'Write-Host $__sg',
    `try { $__sg = [scriptblock]::Create($__sg) } catch { Write-Host $_ -ForegroundColor Red; ${keepOpen ? '$__sg = {}' : 'exit 1'} }`,
    ...(keepOpen ? ['. $__sg'] : [COUNT_FAILURES, '. $__sg', 'exit $SgFailed']),
  ].join('; ');
  return {
    args: [...(keepOpen ? ['-NoExit'] : []), '-Command', command],
    env: { SPROUTGIT_HOOK_SCRIPT: script },
  };
}
