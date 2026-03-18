import { Notice, Plugin, normalizePath } from "obsidian";
import { ThemeSwitcherSettingTab } from "./settings";
import { ThemeEditorService, type ThemeEditorHost, type ThemeFileEntry } from "./theme-editor/service";
import type { ThemeEditorSettings, ThemeVersionMeta, ThemeVersionStore } from "./theme-editor/types";

export interface ThemeRule {
	startHour: number;
	startMinute: number;
	endHour: number;
	endMinute: number;
	theme: string;
}

export interface ThemeSwitcherSettings {
	rules: ThemeRule[];
	editor: ThemeEditorSettings;
}

const DEFAULT_EDITOR_SETTINGS: ThemeEditorSettings = {
	selectedTheme: "",
	versionStores: {},
	stickyProperties: {},
};

export const DEFAULT_SETTINGS: ThemeSwitcherSettings = {
	rules: [],
	editor: DEFAULT_EDITOR_SETTINGS,
};

interface InternalCustomCssApi {
	theme?: unknown;
	themes?: unknown;
	setTheme?: ((themeName: string) => void | Promise<void>) | undefined;
}

interface InternalAppApi {
	customCss?: InternalCustomCssApi;
	setTheme?: ((themeName: string) => void | Promise<void>) | undefined;
}

interface InternalVaultConfigApi {
	getConfig?: ((key: string) => unknown) | undefined;
	setConfig?: ((key: string, value: unknown) => void | Promise<void>) | undefined;
}

export default class ThemeSwitcherPlugin extends Plugin implements ThemeEditorHost {
	settings: ThemeSwitcherSettings = DEFAULT_SETTINGS;
	installedThemes: string[] = [];
	installedThemeFiles: string[] = [];
	themeEditor: ThemeEditorService = new ThemeEditorService(this);

	private lastAppliedTheme = "";
	private themeFileEntries: ThemeFileEntry[] = [];

	private static readonly CHECK_INTERVAL_MS = 60 * 1000;

	async onload() {
		await this.loadSettings();
		await this.refreshInstalledThemes();

		this.addSettingTab(new ThemeSwitcherSettingTab(this.app, this));

		this.addCommand({
			id: "refresh-theme-for-current-time",
			name: "Apply theme for current time",
			callback: async () => {
				await this.applyThemeForCurrentTime(true);
			},
		});

		this.addCommand({
			id: "refresh-installed-theme-list",
			name: "Refresh installed theme list",
			callback: async () => {
				const themes = await this.refreshInstalledThemes();
				new Notice(`Theme controller: found ${themes.length} themes`);
			},
		});

		await this.applyThemeForCurrentTime();

		const intervalId = window.setInterval(() => {
			void this.applyThemeForCurrentTime();
		}, ThemeSwitcherPlugin.CHECK_INTERVAL_MS);
		this.registerInterval(intervalId);
	}

	async loadSettings() {
		const loaded = await this.loadData() as Partial<ThemeSwitcherSettings> | null;
		const loadedRules = Array.isArray(loaded?.rules) ? loaded.rules : DEFAULT_SETTINGS.rules;
		const loadedEditor = this.normalizeEditorSettings(loaded?.editor);
		this.settings = {
			rules: this.normalizeRules(loadedRules),
			editor: loadedEditor,
		};
	}

	async saveSettings() {
		this.settings.rules = this.normalizeRules(this.settings.rules);
		this.settings.editor = this.normalizeEditorSettings(this.settings.editor);
		await this.saveData(this.settings);
	}

	private normalizeRules(rules: ThemeRule[]): ThemeRule[] {
		return rules.map(rule => ({
			startHour: this.clampNumber(rule.startHour, 0, 23),
			startMinute: this.clampNumber(rule.startMinute, 0, 59),
			endHour: this.clampNumber(rule.endHour, 0, 23),
			endMinute: this.clampNumber(rule.endMinute, 0, 59),
			theme: typeof rule.theme === "string" ? rule.theme.trim() : "",
		}));
	}

	private normalizeEditorSettings(editor: Partial<ThemeEditorSettings> | undefined): ThemeEditorSettings {
		const selectedTheme = typeof editor?.selectedTheme === "string" ? editor.selectedTheme.trim() : "";
		const versionStores: Record<string, ThemeVersionStore> = {};
		const stickyProperties: Record<string, string[]> = {};

		if (editor?.versionStores && typeof editor.versionStores === "object") {
			for (const [rawKey, rawStore] of Object.entries(editor.versionStores)) {
				const key = this.normalizeThemeKey(rawKey);
				if (!key) continue;
				versionStores[key] = this.normalizeVersionStore(rawStore);
			}
		}
		if (editor?.stickyProperties && typeof editor.stickyProperties === "object") {
			for (const [rawKey, rawStickyList] of Object.entries(editor.stickyProperties)) {
				const key = this.normalizeThemeKey(rawKey);
				if (!key) continue;
				const list = this.normalizeStickyList(rawStickyList);
				if (!list.length) continue;
				stickyProperties[key] = list;
			}
		}

		return {
			selectedTheme,
			versionStores,
			stickyProperties,
		};
	}

	private normalizeVersionStore(rawStore: Partial<ThemeVersionStore> | undefined): ThemeVersionStore {
		const baseVersionId = typeof rawStore?.baseVersionId === "string" ? rawStore.baseVersionId : null;
		const versionsRaw = Array.isArray(rawStore?.versions) ? rawStore?.versions : [];
		const versions: ThemeVersionMeta[] = versionsRaw
			.map(version => {
				if (!version || typeof version !== "object") return null;
				const id = typeof version.id === "string" ? version.id : "";
				const label = typeof version.label === "string" ? version.label : "";
				const createdAt = typeof version.createdAt === "string" ? version.createdAt : new Date(0).toISOString();
				const filePath = typeof version.filePath === "string" ? version.filePath : "";
				const byteSize = Number.isFinite(Number(version.byteSize)) ? Number(version.byteSize) : 0;
				if (!id || !label || !filePath) return null;
				return {
					id,
					label,
					createdAt,
					filePath,
					byteSize,
				};
			})
			.filter((version): version is ThemeVersionMeta => Boolean(version));

		const nextBaseVersionId = baseVersionId && versions.some(version => version.id === baseVersionId)
			? baseVersionId
			: null;

		return {
			baseVersionId: nextBaseVersionId,
			versions,
		};
	}

	private normalizeThemeKey(themeName: string): string {
		return themeName.trim().toLocaleLowerCase();
	}

	private normalizeStickyList(value: unknown): string[] {
		if (!Array.isArray(value)) return [];
		const seen = new Set<string>();
		const list: string[] = [];
		for (const rawItem of value) {
			if (typeof rawItem !== "string") continue;
			const name = rawItem.trim();
			if (!name || seen.has(name)) continue;
			seen.add(name);
			list.push(name);
		}
		return list;
	}

	private clampNumber(value: unknown, min: number, max: number): number {
		const numeric = Number(value);
		if (!Number.isFinite(numeric)) return min;
		return Math.max(min, Math.min(max, Math.floor(numeric)));
	}

	private toMinutes(hour: number, minute: number): number {
		return hour * 60 + minute;
	}

	private isMinuteInRange(nowMinute: number, startMinute: number, endMinute: number): boolean {
		if (startMinute === endMinute) return true;
		if (startMinute < endMinute) {
			return nowMinute >= startMinute && nowMinute < endMinute;
		}
		return nowMinute >= startMinute || nowMinute < endMinute;
	}

	private getRuleIntervals(rule: ThemeRule): Array<[number, number]> {
		const start = this.toMinutes(rule.startHour, rule.startMinute);
		const end = this.toMinutes(rule.endHour, rule.endMinute);
		if (start === end) return [[0, 24 * 60]];
		if (start < end) return [[start, end]];
		return [[start, 24 * 60], [0, end]];
	}

	private rangesOverlap(a: [number, number], b: [number, number]): boolean {
		return a[0] < b[1] && b[0] < a[1];
	}

	private rulesOverlap(a: ThemeRule, b: ThemeRule): boolean {
		const aRanges = this.getRuleIntervals(a);
		const bRanges = this.getRuleIntervals(b);
		for (const rangeA of aRanges) {
			for (const rangeB of bRanges) {
				if (this.rangesOverlap(rangeA, rangeB)) return true;
			}
		}
		return false;
	}

	getRuleConflictMessages(): string[] {
		const messages: string[] = [];
		const rules = this.settings.rules;
		for (let i = 0; i < rules.length; i += 1) {
			const first = rules[i];
			if (!first) continue;
			const firstTheme = first.theme.trim();
			if (!firstTheme) continue;

			for (let j = i + 1; j < rules.length; j += 1) {
				const second = rules[j];
				if (!second) continue;
				const secondTheme = second.theme.trim();
				if (!secondTheme) continue;

				if (!this.rulesOverlap(first, second)) continue;

				if (this.sameThemeName(firstTheme, secondTheme)) {
					messages.push(`Rule ${i + 1} overlaps with rule ${j + 1}. They use the same theme and can likely be merged.`);
				} else {
					messages.push(`Rule ${i + 1} (${firstTheme}) overlaps with rule ${j + 1} (${secondTheme}). This creates conflicting switches.`);
				}
			}
		}
		return messages;
	}

	private findRuleForTime(now: Date): ThemeRule | null {
		if (!this.settings.rules.length) return null;

		const nowMinutes = this.toMinutes(now.getHours(), now.getMinutes());
		const rules = this.settings.rules.map(rule => ({
			rule,
			start: this.toMinutes(rule.startHour, rule.startMinute),
			end: this.toMinutes(rule.endHour, rule.endMinute),
		}));

		for (const { rule, start, end } of rules) {
			if (this.isMinuteInRange(nowMinutes, start, end)) return rule;
		}

		let candidate: { rule: ThemeRule; delta: number } | null = null;
		for (const { rule, start } of rules) {
			const delta = (nowMinutes - start + 24 * 60) % (24 * 60);
			if (candidate === null || delta < candidate.delta) {
				candidate = { rule, delta };
			}
		}

		return candidate?.rule ?? null;
	}

	public async applyThemeForCurrentTime(showNotice = false): Promise<boolean> {
		const rule = this.findRuleForTime(new Date());
		const themeName = rule?.theme?.trim() ?? "";
		if (!themeName) {
			if (showNotice) new Notice("Theme controller: no active rule with a theme name.");
			return false;
		}

		const applied = await this.applyThemeByName(themeName);
		if (showNotice) {
			new Notice(applied
				? `Theme controller: applied "${this.resolveThemeName(themeName)}"`
				: `Theme controller: failed to apply "${themeName}"`);
		}
		return applied;
	}

	public async applyThemeByName(themeName: string): Promise<boolean> {
		const requestedTheme = themeName.trim();
		if (!requestedTheme) return false;
		const resolvedTheme = this.resolveThemeName(requestedTheme);
		const currentTheme = this.getCurrentThemeName();

		if (this.sameThemeName(currentTheme, resolvedTheme) || this.sameThemeName(this.lastAppliedTheme, resolvedTheme)) {
			this.lastAppliedTheme = resolvedTheme;
			return true;
		}

		try {
			const internalApp = this.app as unknown as InternalAppApi;
			const customCss = internalApp.customCss;
			if (customCss && typeof customCss.setTheme === "function") {
				await Promise.resolve(customCss.setTheme(resolvedTheme));
				this.lastAppliedTheme = resolvedTheme;
				return true;
			}

			const vaultWithConfig = this.app.vault as unknown as InternalVaultConfigApi;
			if (typeof vaultWithConfig.setConfig === "function") {
				await Promise.resolve(vaultWithConfig.setConfig("cssTheme", resolvedTheme));
				this.app.workspace.trigger("css-change");
				this.lastAppliedTheme = resolvedTheme;
				return true;
			}

			if (typeof internalApp.setTheme === "function") {
				await Promise.resolve(internalApp.setTheme(resolvedTheme));
				this.lastAppliedTheme = resolvedTheme;
				return true;
			}

			console.warn("Theme controller: unable to find a supported theme API.");
			return false;
		} catch (error) {
			console.error(`Theme controller: failed to apply theme "${resolvedTheme}"`, error);
			return false;
		}
	}

	private resolveThemeName(themeName: string): string {
		const trimmed = themeName.trim();
		if (!trimmed) return "";
		const match = this.installedThemes.find(installed => this.sameThemeName(installed, trimmed));
		return match ?? trimmed;
	}

	public getCurrentThemeName(): string {
		const internalApp = this.app as unknown as InternalAppApi;
		const customCssTheme = internalApp.customCss?.theme;
		if (typeof customCssTheme === "string" && customCssTheme.trim()) {
			return customCssTheme.trim();
		}

		const vaultWithConfig = this.app.vault as unknown as InternalVaultConfigApi;
		const configTheme = vaultWithConfig.getConfig?.("cssTheme");
		if (typeof configTheme === "string" && configTheme.trim()) {
			return configTheme.trim();
		}

		return "";
	}

	public sameThemeName(a: string, b: string): boolean {
		return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
	}

	async refreshInstalledThemes(): Promise<string[]> {
		const themes = new Set<string>();
		const fileEntriesByKey = new Map<string, ThemeFileEntry>();

		try {
			const internalApp = this.app as unknown as InternalAppApi;
			const customCssThemes = internalApp.customCss?.themes;
			if (Array.isArray(customCssThemes)) {
				for (const theme of customCssThemes) {
					if (typeof theme === "string" && theme.trim()) {
						themes.add(theme.trim());
					}
				}
			}

			const scanned = await this.scanThemeFilesFromConfigDir();
			for (const entry of scanned) {
				themes.add(entry.name);
				const key = this.normalizeThemeKey(entry.name);
				if (!fileEntriesByKey.has(key)) {
					fileEntriesByKey.set(key, entry);
				}
			}

			const currentTheme = this.getCurrentThemeName();
			if (currentTheme) themes.add(currentTheme);
		} catch (error) {
			console.error("Theme controller: failed to enumerate themes", error);
		}

		this.themeFileEntries = Array.from(fileEntriesByKey.values())
			.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		this.installedThemes = Array.from(themes)
			.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
		this.installedThemeFiles = this.themeFileEntries.map(entry => entry.path);

		return this.installedThemes;
	}

	private async scanThemeFilesFromConfigDir(): Promise<ThemeFileEntry[]> {
		const adapter = this.app.vault.adapter;
		const root = normalizePath(`${this.app.vault.configDir}/themes`);
		const exists = await adapter.exists(root);
		if (!exists) return [];

		const queue: string[] = [root];
		const visited = new Set<string>();
		const found: ThemeFileEntry[] = [];

		while (queue.length) {
			const folder = queue.shift();
			if (!folder || visited.has(folder)) continue;
			visited.add(folder);

			let listed: { files: string[]; folders: string[] };
			try {
				listed = await adapter.list(folder);
			} catch {
				continue;
			}

			for (const childFolder of listed.folders) {
				queue.push(normalizePath(childFolder));
			}

			for (const file of listed.files) {
				const normalized = normalizePath(file);
				if (!normalized.toLocaleLowerCase().endsWith(".css")) continue;
				const themeName = this.themeNameFromPath(normalized, root);
				if (!themeName) continue;
				found.push({ name: themeName, path: normalized });
			}
		}

		return found;
	}

	private themeNameFromPath(cssFilePath: string, themesRootPath: string): string {
		const normalizedPath = normalizePath(cssFilePath);
		const normalizedRoot = `${normalizePath(themesRootPath)}/`;
		if (!normalizedPath.toLocaleLowerCase().startsWith(normalizedRoot.toLocaleLowerCase())) {
			return "";
		}

		const relativePath = normalizedPath.slice(normalizedRoot.length);
		const parts = relativePath.split("/").filter(Boolean);
		if (!parts.length) return "";

		const fileName = parts[parts.length - 1];
		if (!fileName || !fileName.toLocaleLowerCase().endsWith(".css")) return "";

		if (fileName.toLocaleLowerCase() === "theme.css" && parts.length >= 2) {
			return parts[parts.length - 2] ?? "";
		}
		return fileName.replace(/\.css$/i, "");
	}

	async getInstalledThemes(): Promise<string[]> {
		if (this.installedThemes.length) return [...this.installedThemes];
		return this.refreshInstalledThemes();
	}

	getInstalledThemeFiles(): string[] {
		return [...this.installedThemeFiles];
	}

	getThemeFileEntries(): ThemeFileEntry[] {
		return [...this.themeFileEntries];
	}

	getSelectedEditorTheme(): string {
		return this.settings.editor.selectedTheme;
	}

	async setSelectedEditorTheme(themeName: string): Promise<void> {
		const trimmed = themeName.trim();
		if (this.settings.editor.selectedTheme === trimmed) return;
		this.settings.editor.selectedTheme = trimmed;
		await this.saveSettings();
	}

	getThemeVersionStore(themeName: string): ThemeVersionStore {
		const key = this.normalizeThemeKey(themeName);
		const store = this.settings.editor.versionStores[key];
		if (!store) {
			return {
				baseVersionId: null,
				versions: [],
			};
		}
		return this.normalizeVersionStore(store);
	}

	async saveThemeVersionStore(themeName: string, store: ThemeVersionStore): Promise<void> {
		const key = this.normalizeThemeKey(themeName);
		this.settings.editor.versionStores[key] = this.normalizeVersionStore(store);
		await this.saveSettings();
	}

	getThemeStickyProperties(themeName: string): string[] {
		const key = this.normalizeThemeKey(themeName);
		const sticky = this.settings.editor.stickyProperties[key];
		return this.normalizeStickyList(sticky);
	}

	async setThemeStickyProperty(themeName: string, propertyName: string, sticky: boolean): Promise<void> {
		const key = this.normalizeThemeKey(themeName);
		if (!key) return;

		const name = propertyName.trim();
		if (!name) return;

		const current = this.getThemeStickyProperties(themeName).filter(item => item !== name);
		const next = sticky ? [name, ...current] : current;

		if (next.length) {
			this.settings.editor.stickyProperties[key] = next;
		} else {
			delete this.settings.editor.stickyProperties[key];
		}
		await this.saveSettings();
	}

	async removeRule(index: number): Promise<void> {
		if (index < 0 || index >= this.settings.rules.length) return;
		this.settings.rules.splice(index, 1);
		await this.saveSettings();
	}

	async addRule(rule?: Partial<ThemeRule>): Promise<void> {
		const newRule: ThemeRule = {
			startHour: this.clampNumber(rule?.startHour, 0, 23),
			startMinute: this.clampNumber(rule?.startMinute, 0, 59),
			endHour: this.clampNumber(rule?.endHour, 0, 23),
			endMinute: this.clampNumber(rule?.endMinute, 0, 59),
			theme: typeof rule?.theme === "string" ? rule.theme.trim() : "",
		};
		this.settings.rules.push(newRule);
		await this.saveSettings();
	}

	async updateRule(index: number, patch: Partial<ThemeRule>): Promise<void> {
		const rule = this.settings.rules[index];
		if (!rule) return;
		const updated: ThemeRule = {
			startHour: patch.startHour === undefined ? rule.startHour : this.clampNumber(patch.startHour, 0, 23),
			startMinute: patch.startMinute === undefined ? rule.startMinute : this.clampNumber(patch.startMinute, 0, 59),
			endHour: patch.endHour === undefined ? rule.endHour : this.clampNumber(patch.endHour, 0, 23),
			endMinute: patch.endMinute === undefined ? rule.endMinute : this.clampNumber(patch.endMinute, 0, 59),
			theme: patch.theme === undefined ? rule.theme : patch.theme.trim(),
		};
		this.settings.rules[index] = updated;
		await this.saveSettings();
	}

	clearThemeCache() {
		this.installedThemes = [];
		this.installedThemeFiles = [];
		this.themeFileEntries = [];
	}
}
