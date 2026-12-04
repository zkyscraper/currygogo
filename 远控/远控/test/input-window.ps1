param(
  [string]$OutFile = "$env:TEMP\yaoyang-input-test.txt"
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Yaoyang Input Test'
$form.Width = 620
$form.Height = 240
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true

$text = New-Object System.Windows.Forms.TextBox
$text.Multiline = $true
$text.Dock = 'Fill'
$text.Font = New-Object System.Drawing.Font('Consolas', 14)
$form.Controls.Add($text)

$text.add_TextChanged({
  [System.IO.File]::WriteAllText($OutFile, $text.Text)
})

$form.add_Shown({
  $form.Activate()
  $text.Focus()
  [System.IO.File]::WriteAllText("${OutFile}.ready", 'ready')
})

[System.Windows.Forms.Application]::Run($form)
