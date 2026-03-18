export interface ThemeVersionMeta {
	id: string;
	label: string;
	createdAt: string;
	filePath: string;
	byteSize: number;
}

export interface ThemeVersionStore {
	baseVersionId: string | null;
	versions: ThemeVersionMeta[];
}

export interface ThemeEditorSettings {
	selectedTheme: string;
	versionStores: Record<string, ThemeVersionStore>;
	stickyProperties: Record<string, string[]>;
}

export interface ThemePropertyView {
	name: string;
	themeValue: string;
	overrideValue: string;
	effectiveValue: string;
	computedValue: string;
	definedInTheme: boolean;
	referencedInTheme: boolean;
	fromGlobalCatalog: boolean;
}

export interface ThemePropertyModel {
	themeName: string;
	themePath: string;
	properties: ThemePropertyView[];
}
