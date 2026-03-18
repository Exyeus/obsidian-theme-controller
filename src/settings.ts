import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import ThemeSwitcherPlugin, { ThemeRule } from "./main";
import { ThemeEditorPanel } from "./theme-editor/panel";

const CUSTOM_THEME_OPTION = "__custom_theme__";

export class ThemeSwitcherSettingTab extends PluginSettingTab {
	plugin: ThemeSwitcherPlugin;

	constructor(app: App, plugin: ThemeSwitcherPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("theme-switcher-settings");

		new Setting(containerEl)
			.setName("Theme schedule")
			.setHeading();
		containerEl.createEl("p", {
			cls: "theme-switcher-intro",
			text: "Set a theme for each time range. Start time is inclusive, end time is exclusive.",
		});

		const toolbar = containerEl.createDiv({ cls: "theme-switcher-toolbar" });
		const themeSummary = containerEl.createDiv({ cls: "theme-switcher-theme-summary" });
		const warningContainer = containerEl.createDiv({ cls: "theme-switcher-warning-container" });
		const listContainer = containerEl.createDiv({ cls: "theme-switcher-rule-list" });

		const render = async () => {
			const themes = await this.plugin.getInstalledThemes();
			this.renderThemeSummary(themeSummary, themes);
			this.renderConflictWarnings(warningContainer);
			this.renderRuleList(listContainer, themes, render);
		};

		new Setting(toolbar)
			.addButton(button => button
				.setButtonText("Refresh themes")
				.onClick(async () => {
					this.plugin.clearThemeCache();
					const themes = await this.plugin.refreshInstalledThemes();
					new Notice(`Theme controller: found ${themes.length} themes`);
					await render();
				}))
			.addButton(button => button
				.setButtonText("Apply current rule now")
				.setCta()
				.onClick(async () => {
					await this.plugin.applyThemeForCurrentTime(true);
				}))
			.addButton(button => button
				.setButtonText("Add rule")
				.onClick(async () => {
					await this.plugin.addRule({
						startHour: 8,
						startMinute: 0,
						endHour: 20,
						endMinute: 0,
						theme: "",
					});
					await render();
				}));

		void render();

		const separator = containerEl.createEl("hr", { cls: "theme-controller-section-divider" });
		separator.setAttr("role", "presentation");
		const editorContainer = containerEl.createDiv({ cls: "theme-controller-editor-container" });
		const editorPanel = new ThemeEditorPanel(this.plugin, editorContainer);
		editorPanel.display();
	}

	private renderThemeSummary(containerEl: HTMLElement, themes: string[]) {
		containerEl.empty();
		if (!themes.length) {
			containerEl.setText("No themes detected. Open appearance settings once, then select refresh themes.");
			return;
		}

		const label = themes.length === 1 ? "Detected theme" : "Detected themes";
		containerEl.setText(`${label}: ${themes.join(", ")}`);
	}

	private renderConflictWarnings(containerEl: HTMLElement) {
		containerEl.empty();
		const conflicts = this.plugin.getRuleConflictMessages();
		if (!conflicts.length) return;

		const box = containerEl.createDiv({ cls: "theme-switcher-warning-box" });
		box.createEl("strong", { text: "Rule warnings" });
		for (const message of conflicts) {
			box.createEl("div", { text: `- ${message}` });
		}
	}

	private renderRuleList(
		containerEl: HTMLElement,
		availableThemes: string[],
		rerender: () => Promise<void>,
	) {
		containerEl.empty();

		if (!this.plugin.settings.rules.length) {
			containerEl.createEl("div", {
				cls: "theme-switcher-rule-empty",
				text: "No rules yet. Select add rule to create your first schedule.",
			});
			return;
		}

		this.plugin.settings.rules.forEach((rule, index) => {
			this.renderRuleCard(containerEl, rule, index, availableThemes, rerender);
		});
	}

	private renderRuleCard(
		parentEl: HTMLElement,
		rule: ThemeRule,
		index: number,
		availableThemes: string[],
		rerender: () => Promise<void>,
	) {
		const card = parentEl.createDiv({ cls: "theme-switcher-rule-card" });
		const header = card.createDiv({ cls: "theme-switcher-rule-header" });
		header.createEl("div", { cls: "theme-switcher-rule-title", text: `Rule ${index + 1}` });
		const deleteButton = header.createEl("button", { text: "Delete" });
		deleteButton.classList.add("mod-warning");
		deleteButton.addEventListener("click", () => {
			void (async () => {
				await this.plugin.removeRule(index);
				new Notice("Rule removed");
				await rerender();
			})();
		});

		card.createEl("div", {
			cls: "theme-switcher-rule-preview",
			text: `${formatHM(rule.startHour, rule.startMinute)} -> ${formatHM(rule.endHour, rule.endMinute)} | ${rule.theme || "(no theme)"}`,
		});

		const grid = card.createDiv({ cls: "theme-switcher-rule-grid" });

		const startInput = this.createTimeField(grid, "Start", formatHM(rule.startHour, rule.startMinute));
		startInput.addEventListener("change", () => {
			void (async () => {
				const parsed = parseTime(startInput.value);
				if (!parsed) {
					new Notice("Invalid start time");
					startInput.value = formatHM(rule.startHour, rule.startMinute);
					return;
				}
				await this.plugin.updateRule(index, {
					startHour: parsed.hour,
					startMinute: parsed.minute,
				});
				await rerender();
			})();
		});

		const endInput = this.createTimeField(grid, "End", formatHM(rule.endHour, rule.endMinute));
		endInput.addEventListener("change", () => {
			void (async () => {
				const parsed = parseTime(endInput.value);
				if (!parsed) {
					new Notice("Invalid end time");
					endInput.value = formatHM(rule.endHour, rule.endMinute);
					return;
				}
				await this.plugin.updateRule(index, {
					endHour: parsed.hour,
					endMinute: parsed.minute,
				});
				await rerender();
			})();
		});

		const select = this.createSelectField(grid, "Theme", availableThemes, true);
		const exactTheme = availableThemes.find(theme => isSameTheme(theme, rule.theme)) ?? null;
		const hasCustomTheme = !exactTheme && rule.theme.trim().length > 0;
		select.value = exactTheme ?? (hasCustomTheme ? CUSTOM_THEME_OPTION : "");

		const customThemeField = this.createTextField(grid, "Custom theme", "Enter theme name", rule.theme);
		const customThemeWrapper = customThemeField.parentElement;
		const toggleCustomTheme = (show: boolean) => {
			if (!customThemeWrapper) return;
			customThemeWrapper.style.display = show ? "flex" : "none";
		};
		toggleCustomTheme(hasCustomTheme);

		select.addEventListener("change", () => {
			void (async () => {
				if (!select.value) {
					await this.plugin.updateRule(index, { theme: "" });
					await rerender();
					return;
				}
				if (select.value === CUSTOM_THEME_OPTION) {
					toggleCustomTheme(true);
					customThemeField.focus();
					return;
				}
				toggleCustomTheme(false);
				await this.plugin.updateRule(index, { theme: select.value });
				await rerender();
			})();
		});

		customThemeField.addEventListener("change", () => {
			void (async () => {
				await this.plugin.updateRule(index, { theme: customThemeField.value.trim() });
				await rerender();
			})();
		});

		const footer = card.createDiv({ cls: "theme-switcher-rule-footer" });
		const applyButton = footer.createEl("button", { text: "Apply this theme now" });
		applyButton.addEventListener("click", () => {
			void (async () => {
				const theme = (select.value && select.value !== CUSTOM_THEME_OPTION ? select.value : customThemeField.value).trim();
				if (!theme) {
					new Notice("Theme name is empty");
					return;
				}
				const applied = await this.plugin.applyThemeByName(theme);
				new Notice(applied ? `Applied "${theme}"` : `Failed to apply "${theme}"`);
			})();
		});
	}

	private createTimeField(parentEl: HTMLElement, label: string, value: string): HTMLInputElement {
		const field = parentEl.createDiv({ cls: "theme-switcher-field" });
		field.createEl("label", { text: label });
		const input = field.createEl("input");
		input.type = "time";
		input.value = value;
		return input;
	}

	private createTextField(
		parentEl: HTMLElement,
		label: string,
		placeholder: string,
		value: string,
	): HTMLInputElement {
		const field = parentEl.createDiv({ cls: "theme-switcher-field" });
		field.createEl("label", { text: label });
		const input = field.createEl("input");
		input.type = "text";
		input.placeholder = placeholder;
		input.value = value;
		return input;
	}

	private createSelectField(
		parentEl: HTMLElement,
		label: string,
		options: string[],
		includeCustomOption: boolean,
	): HTMLSelectElement {
		const field = parentEl.createDiv({ cls: "theme-switcher-field" });
		field.createEl("label", { text: label });
		const select = field.createEl("select");
		select.createEl("option", { text: "Select theme", value: "" });
		for (const option of options) {
			select.createEl("option", { text: option, value: option });
		}
		if (includeCustomOption) {
			select.createEl("option", { text: "Custom theme name", value: CUSTOM_THEME_OPTION });
		}
		return select;
	}
}

function formatHM(hour: number, minute: number): string {
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseTime(value: string): { hour: number; minute: number } | null {
	const parts = value.split(":");
	if (parts.length !== 2) return null;
	const hour = Number(parts[0]);
	const minute = Number(parts[1]);
	if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
	if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
	return { hour, minute };
}

function isSameTheme(a: string, b: string): boolean {
	return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}
