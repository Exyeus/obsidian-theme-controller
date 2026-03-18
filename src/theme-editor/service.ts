import { normalizePath } from "obsidian";
import {
	collectGlobalCustomProperties,
	mergeControllerOverrides,
	parseCustomPropertyDefinitions,
	parseCustomPropertyReferences,
	stripControllerOverrideBlock,
} from "./css-utils";
import type {
	ThemePropertyModel,
	ThemePropertyView,
	ThemeVersionMeta,
	ThemeVersionStore,
} from "./types";

const MAX_SNAPSHOTS_PER_THEME = 40;

export interface ThemeFileEntry {
	name: string;
	path: string;
}

export interface ThemeEditorHost {
	readonly app: { vault: { adapter: { exists(path: string): Promise<boolean>; read(path: string): Promise<string>; write(path: string, data: string): Promise<void>; mkdir(path: string): Promise<void>; remove(path: string): Promise<void> }; configDir: string } };
	readonly manifest: { id: string };
	getThemeFileEntries(): ThemeFileEntry[];
	getCurrentThemeName(): string;
	applyThemeByName(themeName: string): Promise<boolean>;
	sameThemeName(a: string, b: string): boolean;
	getThemeVersionStore(themeName: string): ThemeVersionStore;
	saveThemeVersionStore(themeName: string, store: ThemeVersionStore): Promise<void>;
}

export class ThemeEditorService {
	private readonly host: ThemeEditorHost;
	private globalPropertyCache: string[] | null = null;

	constructor(host: ThemeEditorHost) {
		this.host = host;
	}

	async getEditableThemeNames(): Promise<string[]> {
		const names = this.host.getThemeFileEntries().map(entry => entry.name);
		return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
	}

	async refreshGlobalPropertyCatalog(): Promise<string[]> {
		const catalog = Array.from(collectGlobalCustomProperties())
			.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
		this.globalPropertyCache = catalog;
		return [...catalog];
	}

	async loadThemePropertyModel(themeName: string): Promise<ThemePropertyModel> {
		const themePath = this.resolveThemePath(themeName);
		if (!themePath) {
			throw new Error(`Theme file was not found for "${themeName}"`);
		}

		const css = await this.host.app.vault.adapter.read(themePath);
		const { cssWithoutOverrides, overrideMap } = stripControllerOverrideBlock(css);
		const themeDefinitions = parseCustomPropertyDefinitions(cssWithoutOverrides);
		const references = parseCustomPropertyReferences(cssWithoutOverrides);
		const globalCatalog = await this.getGlobalPropertyCatalog();
		const globalSet = new Set<string>(globalCatalog);

		const allProperties = new Set<string>();
		for (const key of themeDefinitions.keys()) allProperties.add(key);
		for (const key of overrideMap.keys()) allProperties.add(key);
		for (const key of references.values()) allProperties.add(key);
		for (const key of globalSet.values()) allProperties.add(key);

		const properties: ThemePropertyView[] = Array.from(allProperties)
			.filter(name => name.startsWith("--"))
			.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
			.map(name => {
				const themeValue = themeDefinitions.get(name) ?? "";
				const overrideValue = overrideMap.get(name) ?? "";
				const effectiveValue = overrideValue || themeValue;
				return {
					name,
					themeValue,
					overrideValue,
					effectiveValue,
					computedValue: this.getComputedPropertyValue(name),
					definedInTheme: themeDefinitions.has(name),
					referencedInTheme: references.has(name),
					fromGlobalCatalog: globalSet.has(name),
				};
			});

		return {
			themeName,
			themePath,
			properties,
		};
	}

	async saveThemeOverrides(themeName: string, overrides: Record<string, string>): Promise<number> {
		const themePath = this.resolveThemePath(themeName);
		if (!themePath) {
			throw new Error(`Theme file was not found for "${themeName}"`);
		}

		const css = await this.host.app.vault.adapter.read(themePath);
		const mergedCss = mergeControllerOverrides(css, overrides);
		await this.host.app.vault.adapter.write(themePath, mergedCss);

		if (this.host.sameThemeName(this.host.getCurrentThemeName(), themeName)) {
			await this.host.applyThemeByName(themeName);
		}

		return Object.keys(overrides).length;
	}

	getVersionStore(themeName: string): ThemeVersionStore {
		return this.host.getThemeVersionStore(themeName);
	}

	listSnapshots(themeName: string): ThemeVersionMeta[] {
		const store = this.getVersionStore(themeName);
		return [...store.versions];
	}

	async createSnapshot(themeName: string, label?: string): Promise<ThemeVersionMeta> {
		const themePath = this.resolveThemePath(themeName);
		if (!themePath) {
			throw new Error(`Theme file was not found for "${themeName}"`);
		}

		const content = await this.host.app.vault.adapter.read(themePath);
		const versionId = this.generateVersionId();
		const createdAt = new Date().toISOString();
		const snapshotLabel = label?.trim() || `Snapshot ${formatLocalDateTime(new Date())}`;
		const snapshotPath = this.getSnapshotPath(themeName, versionId);

		await this.ensureDirectory(normalizePath(this.getSnapshotFolder(themeName)));
		await this.host.app.vault.adapter.write(snapshotPath, content);

		const entry: ThemeVersionMeta = {
			id: versionId,
			label: snapshotLabel,
			createdAt,
			filePath: snapshotPath,
			byteSize: content.length,
		};

		const store = this.getVersionStore(themeName);
		const nextVersions = [entry, ...store.versions.filter(version => version.id !== versionId)];
		const removed = nextVersions.slice(MAX_SNAPSHOTS_PER_THEME);
		const kept = nextVersions.slice(0, MAX_SNAPSHOTS_PER_THEME);

		for (const oldVersion of removed) {
			await this.safeRemove(oldVersion.filePath);
		}

		const baseVersionId = store.baseVersionId && kept.some(version => version.id === store.baseVersionId)
			? store.baseVersionId
			: null;

		await this.host.saveThemeVersionStore(themeName, {
			baseVersionId,
			versions: kept,
		});

		return entry;
	}

	async setBaseVersion(themeName: string, versionId: string): Promise<boolean> {
		const store = this.getVersionStore(themeName);
		if (!store.versions.some(version => version.id === versionId)) {
			return false;
		}
		await this.host.saveThemeVersionStore(themeName, {
			baseVersionId: versionId,
			versions: [...store.versions],
		});
		return true;
	}

	async restoreSnapshot(themeName: string, versionId: string): Promise<boolean> {
		const store = this.getVersionStore(themeName);
		const version = store.versions.find(item => item.id === versionId);
		if (!version) return false;

		const themePath = this.resolveThemePath(themeName);
		if (!themePath) return false;

		const exists = await this.host.app.vault.adapter.exists(version.filePath);
		if (!exists) return false;

		const content = await this.host.app.vault.adapter.read(version.filePath);
		await this.host.app.vault.adapter.write(themePath, content);
		if (this.host.sameThemeName(this.host.getCurrentThemeName(), themeName)) {
			await this.host.applyThemeByName(themeName);
		}
		return true;
	}

	async rollbackToBase(themeName: string): Promise<boolean> {
		const store = this.getVersionStore(themeName);
		if (!store.baseVersionId) return false;

		await this.createSnapshot(themeName, "Auto snapshot before rollback");
		return this.restoreSnapshot(themeName, store.baseVersionId);
	}

	private resolveThemePath(themeName: string): string | null {
		const entry = this.host.getThemeFileEntries()
			.find(item => this.host.sameThemeName(item.name, themeName));
		return entry?.path ?? null;
	}

	private async getGlobalPropertyCatalog(): Promise<string[]> {
		if (this.globalPropertyCache) return [...this.globalPropertyCache];
		return this.refreshGlobalPropertyCatalog();
	}

	private getComputedPropertyValue(propertyName: string): string {
		try {
			return getComputedStyle(document.body).getPropertyValue(propertyName).trim();
		} catch {
			return "";
		}
	}

	private getSnapshotRoot(): string {
		return normalizePath(`${this.host.app.vault.configDir}/plugins/${this.host.manifest.id}/theme-controller-versions`);
	}

	private getSnapshotFolder(themeName: string): string {
		return normalizePath(`${this.getSnapshotRoot()}/${this.themeKey(themeName)}`);
	}

	private getSnapshotPath(themeName: string, versionId: string): string {
		return normalizePath(`${this.getSnapshotFolder(themeName)}/${versionId}.css`);
	}

	private themeKey(themeName: string): string {
		const normalized = themeName.trim().toLocaleLowerCase();
		const slug = normalized.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "theme";
		const hash = this.simpleHash(normalized).toString(36);
		return `${slug}-${hash}`;
	}

	private simpleHash(text: string): number {
		let hash = 0;
		for (let i = 0; i < text.length; i += 1) {
			hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
		}
		return hash;
	}

	private generateVersionId(): string {
		const now = new Date();
		const stamp = [
			now.getFullYear(),
			String(now.getMonth() + 1).padStart(2, "0"),
			String(now.getDate()).padStart(2, "0"),
			"-",
			String(now.getHours()).padStart(2, "0"),
			String(now.getMinutes()).padStart(2, "0"),
			String(now.getSeconds()).padStart(2, "0"),
		].join("");
		const randomPart = Math.floor(Math.random() * 1_000_000).toString(36).padStart(4, "0");
		return `${stamp}-${randomPart}`;
	}

	private async ensureDirectory(folderPath: string): Promise<void> {
		const parts = normalizePath(folderPath).split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			const exists = await this.host.app.vault.adapter.exists(current);
			if (!exists) {
				try {
					await this.host.app.vault.adapter.mkdir(current);
				} catch {
					// Ignore races.
				}
			}
		}
	}

	private async safeRemove(path: string): Promise<void> {
		try {
			const exists = await this.host.app.vault.adapter.exists(path);
			if (exists) await this.host.app.vault.adapter.remove(path);
		} catch {
			// Ignore cleanup errors.
		}
	}
}

function formatLocalDateTime(date: Date): string {
	return [
		date.getFullYear(),
		"-",
		String(date.getMonth() + 1).padStart(2, "0"),
		"-",
		String(date.getDate()).padStart(2, "0"),
		" ",
		String(date.getHours()).padStart(2, "0"),
		":",
		String(date.getMinutes()).padStart(2, "0"),
		":",
		String(date.getSeconds()).padStart(2, "0"),
	].join("");
}
