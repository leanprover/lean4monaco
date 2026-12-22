import { ColorTheme, ColorThemeKind, EditorApi, InfoviewApi } from "@leanprover/infoview-api"
import { EditorRpcApi, Rpc } from "./vscode-lean4/vscode-lean4/src/rpc"
import { ViewColumn, Disposable, EventEmitter } from "vscode"
import { IColorTheme, IConfigurationService, IThemeService, IEditorOptions } from "vscode/services"
import * as colorUtils from 'vscode/vscode/vs/platform/theme/common/colorUtils'
import { ColorScheme } from 'vscode/vscode/vs/platform/theme/common/theme'
import * as editorOptions from 'vscode/vscode/vs/editor/common/config/editorOptions'

export class IFrameInfoWebview {

  visible = true

  private onDidDisposeEmitter = new EventEmitter<void>()
  onDidDispose = this.onDidDisposeEmitter.event

  api: InfoviewApi

  constructor(private iframe: HTMLIFrameElement, public rpc: Rpc) {
    this.api = rpc.getApi<InfoviewApi>()
  }

  dispose() {
    this.iframe.remove()
    this.onDidDisposeEmitter.fire()
  }

  reveal(viewColumn?: ViewColumn, preserveFocus?: boolean) {

  }
}

export class IFrameInfoWebviewFactory {
  private infoviewElement: HTMLElement
  private iframe: HTMLIFrameElement

  constructor(private themeService: IThemeService, private configurationService: IConfigurationService, private fontFiles: FontFace[]) { }

  setInfoviewElement(infoviewElement: HTMLElement) {
    this.infoviewElement = infoviewElement
  }

  make(editorRpcApi: EditorRpcApi, stylesheet: string) {
    this.iframe = document.createElement("iframe")
    this.infoviewElement.append(this.iframe)
    this.iframe.contentWindow!.document.open()
    this.iframe.contentWindow!.document.write(this.initialHtml(stylesheet))
    this.iframe.contentWindow!.document.close()

    this.updateCssVars()
    this.themeService.onDidColorThemeChange(() => { this.updateCssVars() })

    // Note that an extension can send data to its webviews using webview.postMessage().
    // This method sends any JSON serializable data to the webview. The message is received
    // inside the webview through the standard message event.
    // The receiving of these messages is done inside webview\index.ts where it
    // calls window.addEventListener('message',...
    const rpc = new Rpc(m => {
      try {
        // JSON.stringify is needed here to serialize getters such as `Position.line` and `Position.character`
        void this.iframe.contentWindow!.postMessage(JSON.stringify(m))
      } catch (e) {
        // ignore any disposed object exceptions
      }
    })
    rpc.register(editorRpcApi)

    // Similarly, we can received data from the webview by listening to onDidReceiveMessage.
    document.defaultView!.addEventListener('message', m => {
      if (m.source != this.iframe.contentWindow) { return }
      try {
        rpc.messageReceived(JSON.parse(m.data))
      } catch {
        // ignore any disposed object exceptions
      }
    })

    return new IFrameInfoWebview(this.iframe, rpc)
  }

  getCodeTheme(): ColorTheme {
    const theme = this.themeService.getColorTheme()
    const builtinThemeByScheme: Record<ColorScheme, ColorThemeKind> = {
      [ColorScheme.LIGHT]: 'light',
      [ColorScheme.DARK]: 'dark',
      [ColorScheme.HIGH_CONTRAST_DARK]: 'high-contrast',
      [ColorScheme.HIGH_CONTRAST_LIGHT]: 'high-contrast-light',
    }
    const builtinTheme = builtinThemeByScheme[theme.type]
    const themeData = theme as {
      id?: string
      isLoaded?: boolean
      themeTokenColors?: unknown[]
      tokenColors?: Array<{
        scope?: string | string[]
        settings: { foreground?: string; background?: string; fontStyle?: string }
      }>
    }
    if (
      themeData.isLoaded &&
      Array.isArray(themeData.themeTokenColors) &&
      themeData.themeTokenColors.length > 0
    ) {
      const rules = themeData.tokenColors
      if (Array.isArray(rules) && rules.length > 0) {
        const type =
          theme.type === ColorScheme.LIGHT || theme.type === ColorScheme.HIGH_CONTRAST_LIGHT
            ? 'light'
            : 'dark'
        const fg = rules[0]?.settings?.foreground ?? theme.getColor('editor.foreground')?.toString()
        const bg = rules[0]?.settings?.background ?? theme.getColor('editor.background')?.toString()
        return {
          name: themeData.id ?? theme.label,
          displayName: theme.label,
          type,
          settings: rules,
          fg,
          bg,
        }
      }
    }
    return builtinTheme
  }

  private updateCssVars() {
    // See also https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/webview/browser/themeing.ts

    const theme = this.themeService.getColorTheme()
    const documentStyle = this.iframe.contentDocument?.documentElement.style
    const colors: Array<{id:string}> = (colorUtils as any).getColorRegistry().getColors()

    const exportedColors = colors.reduce<Record<string, string>>((colors, entry) => {
      const color = theme.getColor(entry.id)
      if (color) {
        // Intentionally replace only the first dot rather than all dots.
        // This matches VS Code's webview themeing.ts,
        // which `@leanprover/infoview` relies on.
        colors['vscode-' + entry.id.replace('.', '-')] = color.toString()
      }
      return colors
    }, {})

    const EDITOR_FONT_DEFAULTS = (editorOptions as any).EDITOR_FONT_DEFAULTS
    const configuration: any = this.configurationService.getValue<IEditorOptions>('editor')
    const editorFontFamily = configuration.fontFamily || EDITOR_FONT_DEFAULTS.fontFamily
    const editorFontWeight = configuration.fontWeight || EDITOR_FONT_DEFAULTS.fontWeight
    const editorFontSize = configuration.fontSize || EDITOR_FONT_DEFAULTS.fontSize
    const linkUnderlines = this.configurationService.getValue('accessibility.underlineLinks')

    const styles: {[id: string]: string} = {
      'vscode-font-family': '-apple-system,BlinkMacSystemFont,Segoe WPC,Segoe UI,HelveticaNeue-Light,system-ui,Ubuntu,Droid Sans,sans-serif',
      'vscode-font-weight': 'normal',
      'vscode-font-size': '13px',
      'vscode-editor-font-family': editorFontFamily,
      'vscode-editor-font-weight': editorFontWeight,
      'vscode-editor-font-size': editorFontSize + 'px',
      'text-link-decoration': linkUnderlines ? 'underline' : 'none',
      ...exportedColors
    }

    for (const id in styles) {
      documentStyle?.setProperty(`--${id}`, styles[id])
    }

    this.iframe.contentDocument?.documentElement.setAttribute('class', `${this.apiThemeClassName(theme)}`)
    this.fontFiles.map(font => {
      this.iframe.contentDocument?.fonts.add(font)
    })
  }

  private apiThemeClassName(theme: IColorTheme) {
      switch (theme.type) {
          case ColorScheme.LIGHT: return 'vscode-light';
          case ColorScheme.DARK: return 'vscode-dark';
          case ColorScheme.HIGH_CONTRAST_DARK: return 'vscode-high-contrast';
          case ColorScheme.HIGH_CONTRAST_LIGHT: return 'vscode-high-contrast-light';
      }
  }

  private initialHtml(stylesheet: string) {
    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8" />
        <meta http-equiv="Content-type" content="text/html;charset=utf-8">
        <title>Infoview</title>
        <style>${stylesheet}</style>
        <style>
          body {
            background-color: var(--vscode-editor-background);
            color: var(--vscode-editor-foreground);
          }
        </style>
        <link rel="stylesheet" href="/infoview/index.css">
        <link rel="stylesheet" href="${new URL('./css/vscode_webview.css', import.meta.url)}">
        <link rel="stylesheet" href="${new URL('./css/custom.css', import.meta.url)}">
      </head>
      <body>
        <div id="react_root"></div>
        <script type="module" src="/infoview/webview.js"></script>
      </body>
      </html>`
  }
}
