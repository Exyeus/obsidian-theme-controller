const CONTROLLER_BLOCK_START = "/* Obsidian Theme Controller overrides start */";
const CONTROLLER_BLOCK_END = "/* Obsidian Theme Controller overrides end */";

export function getControllerOverrideMarkers() {
	return {
		start: CONTROLLER_BLOCK_START,
		end: CONTROLLER_BLOCK_END,
	};
}

export function parseCustomPropertyDefinitions(cssText: string): Map<string, string> {
	const result = new Map<string, string>();
	const definitionRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
	let match: RegExpExecArray | null = definitionRegex.exec(cssText);
	while (match) {
		const propertyName = match[1]?.trim() ?? "";
		const propertyValue = match[2]?.trim() ?? "";
		if (propertyName) {
			result.set(propertyName, propertyValue);
		}
		match = definitionRegex.exec(cssText);
	}
	return result;
}

export function parseCustomPropertyReferences(cssText: string): Set<string> {
	const references = new Set<string>();
	const refRegex = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
	let match: RegExpExecArray | null = refRegex.exec(cssText);
	while (match) {
		const propertyName = match[1]?.trim();
		if (propertyName) {
			references.add(propertyName);
		}
		match = refRegex.exec(cssText);
	}
	return references;
}

export function stripControllerOverrideBlock(cssText: string): { cssWithoutOverrides: string; overrideMap: Map<string, string> } {
	const startIndex = cssText.indexOf(CONTROLLER_BLOCK_START);
	const endIndex = cssText.indexOf(CONTROLLER_BLOCK_END);
	if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
		return {
			cssWithoutOverrides: cssText,
			overrideMap: new Map<string, string>(),
		};
	}

	const blockEnd = endIndex + CONTROLLER_BLOCK_END.length;
	const blockText = cssText.slice(startIndex, blockEnd);
	const cssWithoutOverrides = `${cssText.slice(0, startIndex).trimEnd()}\n${cssText.slice(blockEnd).trimStart()}`.trim();
	const overrideMap = parseCustomPropertyDefinitions(blockText);

	return {
		cssWithoutOverrides,
		overrideMap,
	};
}

export function buildControllerOverrideBlock(overrides: Record<string, string>): string {
	const entries = Object.entries(overrides)
		.map(([name, value]) => [name.trim(), value.trim()] as const)
		.filter(([name, value]) => name.startsWith("--") && value.length > 0)
		.sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }));

	if (!entries.length) return "";

	const lines: string[] = [];
	lines.push(CONTROLLER_BLOCK_START);
	lines.push(":root, .theme-light, .theme-dark {");
	for (const [name, value] of entries) {
		lines.push(`\t${name}: ${value};`);
	}
	lines.push("}");
	lines.push(CONTROLLER_BLOCK_END);
	return lines.join("\n");
}

export function mergeControllerOverrides(cssText: string, overrides: Record<string, string>): string {
	const { cssWithoutOverrides } = stripControllerOverrideBlock(cssText);
	const block = buildControllerOverrideBlock(overrides);
	if (!block) return `${cssWithoutOverrides.trimEnd()}\n`;
	return `${cssWithoutOverrides.trimEnd()}\n\n${block}\n`;
}

export function collectGlobalCustomProperties(): Set<string> {
	const properties = new Set<string>();

	try {
		const styleSheets = Array.from(document.styleSheets);
		for (const styleSheet of styleSheets) {
			try {
				collectFromCssRules(properties, styleSheet.cssRules);
			} catch {
				// Ignore protected style sheets.
			}
		}
	} catch {
		// Ignore and fallback to computed styles.
	}

	try {
		const computed = getComputedStyle(document.body);
		for (let index = 0; index < computed.length; index += 1) {
			const key = computed.item(index);
			if (key.startsWith("--")) properties.add(key);
		}
	} catch {
		// Ignore.
	}

	return properties;
}

function collectFromCssRules(target: Set<string>, cssRules: CSSRuleList) {
	for (const rule of Array.from(cssRules)) {
		if (isRuleWithStyle(rule)) {
			const style = rule.style;
			for (let index = 0; index < style.length; index += 1) {
				const propertyName = style.item(index);
				if (propertyName.startsWith("--")) {
					target.add(propertyName);
				}
			}
		}

		if (hasNestedRules(rule)) {
			collectFromCssRules(target, rule.cssRules);
		}
	}
}

function isRuleWithStyle(rule: CSSRule): rule is CSSStyleRule {
	return "style" in rule && Boolean((rule as CSSStyleRule).style);
}

function hasNestedRules(rule: CSSRule): rule is CSSMediaRule {
	return "cssRules" in rule && Boolean((rule as CSSMediaRule).cssRules);
}

export function normalizeColorToHex(value: string): string | null {
	const text = value.trim();
	if (!text) return null;

	// Fast path for #RRGGBB
	if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toLowerCase();
	if (/^#[0-9a-fA-F]{3}$/.test(text)) {
		const r = text[1];
		const g = text[2];
		const b = text[3];
		if (!r || !g || !b) return null;
		return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
	}

	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d");
	if (!context) return null;
	context.fillStyle = "#000000";
	context.fillStyle = text;
	const resolved = context.fillStyle;
	if (!resolved || resolved === "#000000" && text.toLocaleLowerCase() !== "#000000" && text.toLocaleLowerCase() !== "black") {
		return null;
	}

	if (/^#[0-9a-fA-F]{6}$/.test(resolved)) {
		return resolved.toLocaleLowerCase();
	}

	const match = resolved.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
	if (!match) return null;
	const r = clampToByte(Number(match[1]));
	const g = clampToByte(Number(match[2]));
	const b = clampToByte(Number(match[3]));
	return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function clampToByte(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(255, Math.round(value)));
}
