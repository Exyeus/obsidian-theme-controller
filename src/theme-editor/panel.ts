import { Notice, Setting } from "obsidian";
import type ThemeControllerPlugin from "../main";
import { normalizeColorToHex } from "./css-utils";
import type { ThemePropertyModel, ThemePropertyView, ThemeVersionMeta } from "./types";

export class ThemeEditorPanel {
	private readonly plugin: ThemeControllerPlugin;
	private readonly containerEl: HTMLElement;
	private selectedTheme = "";
	private selectedVersionId = "";
	private searchText = "";
	private snapshotLabel = "";
	private model: ThemePropertyModel | null = null;
	private editedValues = new Map<string, string>();
	private stickyProperties: string[] = [];
	private propertyListHostEl: HTMLElement | null = null;

	constructor(plugin: ThemeControllerPlugin, containerEl: HTMLElement) {
		this.plugin = plugin;
		this.containerEl = containerEl;
		this.selectedTheme = plugin.getSelectedEditorTheme();
	}

	display() {
		void this.render();
	}

	private async render() {
		this.containerEl.empty();
		this.containerEl.addClass("theme-controller-editor");
		this.propertyListHostEl = null;

		new Setting(this.containerEl)
			.setName("Theme editor")
			.setHeading();

		const editableThemes = await this.plugin.themeEditor.getEditableThemeNames();
		if (!editableThemes.length) {
			this.containerEl.createEl("div", {
				cls: "theme-controller-editor-empty",
				text: "No editable theme files found. Install at least one community theme first.",
			});
			return;
		}

		if (!editableThemes.some(theme => this.plugin.sameThemeName(theme, this.selectedTheme))) {
			this.selectedTheme = editableThemes[0] ?? "";
			await this.plugin.setSelectedEditorTheme(this.selectedTheme);
			this.model = null;
			this.editedValues.clear();
			this.stickyProperties = [];
		}

		if (!this.selectedTheme) {
			this.containerEl.createEl("div", {
				cls: "theme-controller-editor-empty",
				text: "Theme selection is empty.",
			});
			return;
		}

		await this.ensureModelLoaded(this.selectedTheme);
		this.loadStickyProperties(this.selectedTheme);
		this.renderThemeSelector(editableThemes);
		this.renderSnapshotControls();
		this.renderSaveControls();
		this.renderPropertyFilter();
		this.propertyListHostEl = this.containerEl.createDiv({ cls: "theme-controller-property-host" });
		this.renderPropertyList();
	}

	private renderThemeSelector(editableThemes: string[]) {
		new Setting(this.containerEl)
			.setName("Editable theme")
			.setDesc("Select a theme file to inspect and edit.")
			.addDropdown(dropdown => {
				for (const themeName of editableThemes) {
					dropdown.addOption(themeName, themeName);
				}
				dropdown.setValue(this.selectedTheme);
				dropdown.onChange(value => {
					void this.handleThemeChange(value);
				});
			})
			.addButton(button => button
				.setButtonText("Refresh theme files")
				.onClick(async () => {
					this.plugin.clearThemeCache();
					await this.plugin.refreshInstalledThemes();
					this.model = null;
					await this.render();
				}));
	}

	private renderSnapshotControls() {
		if (!this.selectedTheme) return;
		const versions = this.plugin.themeEditor.listSnapshots(this.selectedTheme);
		const store = this.plugin.themeEditor.getVersionStore(this.selectedTheme);
		const baseVersion = versions.find(version => version.id === store.baseVersionId) ?? null;
		const baseDesc = baseVersion
			? `Base version: ${formatVersionLabel(baseVersion)}`
			: "No base version selected.";

		if (!versions.some(version => version.id === this.selectedVersionId)) {
			this.selectedVersionId = versions[0]?.id ?? "";
		}

		new Setting(this.containerEl)
			.setName("Theme versions")
			.setDesc(baseDesc)
			.addDropdown(dropdown => {
				dropdown.addOption("", "Select snapshot");
				for (const version of versions) {
					dropdown.addOption(version.id, formatVersionLabel(version));
				}
				dropdown.setValue(this.selectedVersionId);
				dropdown.onChange(value => {
					this.selectedVersionId = value;
				});
			})
			.addButton(button => button
				.setButtonText("Create snapshot")
				.onClick(async () => {
					const snapshot = await this.plugin.themeEditor.createSnapshot(this.selectedTheme, this.snapshotLabel);
					this.selectedVersionId = snapshot.id;
					this.snapshotLabel = "";
					new Notice(`Snapshot created: ${snapshot.label}`);
					await this.render();
				}));

		new Setting(this.containerEl)
			.setName("Version actions")
			.setDesc("Set base version and restore from snapshots.")
			.addButton(button => button
				.setButtonText("Set selected as base")
				.onClick(async () => {
					if (!this.selectedVersionId) {
						new Notice("Select a snapshot first.");
						return;
					}
					const ok = await this.plugin.themeEditor.setBaseVersion(this.selectedTheme, this.selectedVersionId);
					new Notice(ok ? "Base version updated." : "Failed to set base version.");
					await this.render();
				}))
			.addButton(button => button
				.setButtonText("Restore selected")
				.onClick(async () => {
					if (!this.selectedVersionId) {
						new Notice("Select a snapshot first.");
						return;
					}
					const restored = await this.plugin.themeEditor.restoreSnapshot(this.selectedTheme, this.selectedVersionId);
					if (!restored) {
						new Notice("Failed to restore selected snapshot.");
						return;
					}
					new Notice("Snapshot restored.");
					this.model = null;
					await this.render();
				}))
			.addButton(button => button
				.setButtonText("Rollback to base")
				.setWarning()
				.onClick(async () => {
					const rolledBack = await this.plugin.themeEditor.rollbackToBase(this.selectedTheme);
					if (!rolledBack) {
						new Notice("No base version configured, or rollback failed.");
						return;
					}
					new Notice("Rolled back to base version.");
					this.model = null;
					await this.render();
				}));

		new Setting(this.containerEl)
			.setName("Snapshot label")
			.setDesc("Used when creating a new snapshot.")
			.addText(text => {
				text.setPlaceholder("Optional label");
				text.setValue(this.snapshotLabel);
				text.onChange(value => {
					this.snapshotLabel = value;
				});
			});
	}

	private renderSaveControls() {
		new Setting(this.containerEl)
			.setName("Save changes")
			.setDesc("Save edited properties as controller overrides in the selected theme file.")
			.addButton(button => button
				.setButtonText("Save property changes")
				.setCta()
				.onClick(async () => {
					await this.saveEdits();
				}))
			.addButton(button => button
				.setButtonText("Reset unsaved edits")
				.onClick(async () => {
					if (!this.model) return;
					this.editedValues = new Map(this.model.properties.map(property => [property.name, property.effectiveValue]));
					await this.render();
				}));
	}

	private renderPropertyFilter() {
		new Setting(this.containerEl)
			.setName("Property filter")
			.setDesc("Filter properties by name or value.")
			.addSearch(search => {
				search.setPlaceholder("Filter by property name or value");
				search.setValue(this.searchText);
				search.onChange(value => {
					this.searchText = value.trim();
					this.renderPropertyList();
				});
			})
			.addButton(button => button
				.setButtonText("Refresh property catalog")
				.onClick(async () => {
					await this.plugin.themeEditor.refreshGlobalPropertyCatalog();
					this.model = null;
					await this.render();
				}));
	}

	private renderPropertyList() {
		if (!this.propertyListHostEl) return;
		this.propertyListHostEl.empty();
		if (!this.model) return;

		const block = this.propertyListHostEl.createDiv({ cls: "theme-controller-property-block" });
		const allProperties = this.model.properties;
		const filtered = applyPropertyFilter(allProperties, this.searchText, this.editedValues);
		const stickySet = new Set(this.stickyProperties);
		const ordered = orderPropertiesBySticky(filtered, this.stickyProperties);
		const stickyInView = ordered.reduce((count, property) => count + (stickySet.has(property.name) ? 1 : 0), 0);

		const summary = block.createDiv({ cls: "theme-controller-property-summary" });
		summary.setText(`Showing ${ordered.length} matched properties (${allProperties.length} total). Sticky in view: ${stickyInView}.`);

		if (!ordered.length) {
			block.createDiv({
				cls: "theme-controller-editor-empty",
				text: "No properties matched the current filter.",
			});
			return;
		}

		const list = block.createDiv({ cls: "theme-controller-property-list" });
		for (const property of ordered) {
			this.renderPropertyRow(list, property, stickySet.has(property.name));
		}
	}

	private renderPropertyRow(parentEl: HTMLElement, property: ThemePropertyView, isSticky: boolean) {
		const row = parentEl.createDiv({ cls: "theme-controller-property-row" });
		if (isSticky) {
			row.addClass("is-sticky");
		}
		const header = row.createDiv({ cls: "theme-controller-property-header" });
		header.createEl("code", { text: property.name });

		const headerActions = header.createDiv({ cls: "theme-controller-property-header-actions" });
		const badges = headerActions.createDiv({ cls: "theme-controller-property-badges" });
		if (property.definedInTheme) badges.createSpan({ cls: "theme-controller-badge", text: "Defined" });
		if (property.referencedInTheme) badges.createSpan({ cls: "theme-controller-badge", text: "Referenced" });
		if (!property.definedInTheme && property.fromGlobalCatalog) badges.createSpan({ cls: "theme-controller-badge", text: "Global" });
		if (property.overrideValue.trim()) badges.createSpan({ cls: "theme-controller-badge", text: "Override" });
		if (isSticky) {
			const stickyBadge = badges.createSpan({ cls: "theme-controller-badge", text: "Sticky" });
			stickyBadge.addClass("theme-controller-badge-sticky");
		}

		const stickyButton = headerActions.createEl("button", { cls: "theme-controller-sticky-button" });
		stickyButton.setText(isSticky ? "Unstick" : "Sticky");
		if (isSticky) {
			stickyButton.addClass("is-sticky");
		}
		stickyButton.addEventListener("click", () => {
			void this.toggleStickyProperty(property.name, !isSticky);
		});

		const controls = row.createDiv({ cls: "theme-controller-property-controls" });
		const textInput = controls.createEl("input", { type: "text" });
		textInput.value = this.getEditedValue(property);
		textInput.placeholder = property.themeValue || property.computedValue || "(empty)";
		textInput.addEventListener("input", () => {
			this.editedValues.set(property.name, textInput.value);
		});

		const colorHex = normalizeColorToHex(textInput.value || property.themeValue || property.computedValue);
		if (colorHex) {
			const colorInput = controls.createEl("input", { type: "color" });
			colorInput.value = colorHex;
			colorInput.addEventListener("input", () => {
				textInput.value = colorInput.value;
				this.editedValues.set(property.name, colorInput.value);
			});
		}

		const resetButton = controls.createEl("button", { text: "Reset" });
		resetButton.addEventListener("click", () => {
			const baseValue = property.effectiveValue;
			textInput.value = baseValue;
			this.editedValues.set(property.name, baseValue);
		});

		const clearButton = controls.createEl("button", { text: "Clear" });
		clearButton.addEventListener("click", () => {
			textInput.value = "";
			this.editedValues.set(property.name, "");
		});

		const meta = row.createDiv({ cls: "theme-controller-property-meta" });
		const originText = property.themeValue
			? `Theme value: ${property.themeValue}`
			: "Theme value: (not defined)";
		const computedText = property.computedValue
			? `Computed now: ${property.computedValue}`
			: "Computed now: (empty)";
		meta.setText(`${originText} | ${computedText}`);
	}

	private async saveEdits() {
		if (!this.model) return;
		const overrides = buildOverridesFromEdits(this.model, this.editedValues);
		const savedCount = await this.plugin.themeEditor.saveThemeOverrides(this.selectedTheme, overrides);
		new Notice(`Saved ${savedCount} override properties for "${this.selectedTheme}".`);
		this.model = null;
		await this.render();
	}

	private async ensureModelLoaded(themeName: string) {
		if (this.model && this.plugin.sameThemeName(this.model.themeName, themeName)) return;
		const model = await this.plugin.themeEditor.loadThemePropertyModel(themeName);
		this.model = model;
		this.editedValues = new Map(model.properties.map(property => [property.name, property.effectiveValue]));
	}

	private loadStickyProperties(themeName: string) {
		this.stickyProperties = this.plugin.getThemeStickyProperties(themeName);
	}

	private async toggleStickyProperty(propertyName: string, sticky: boolean) {
		if (!this.selectedTheme) return;
		await this.plugin.setThemeStickyProperty(this.selectedTheme, propertyName, sticky);
		this.loadStickyProperties(this.selectedTheme);
		this.renderPropertyList();
	}

	private getEditedValue(property: ThemePropertyView): string {
		return this.editedValues.get(property.name) ?? property.effectiveValue;
	}

	private async handleThemeChange(themeName: string) {
		this.selectedTheme = themeName;
		this.selectedVersionId = "";
		this.model = null;
		this.editedValues.clear();
		this.stickyProperties = [];
		await this.plugin.setSelectedEditorTheme(themeName);
		await this.render();
	}
}

function applyPropertyFilter(
	properties: ThemePropertyView[],
	searchText: string,
	editedValues: Map<string, string>,
): ThemePropertyView[] {
	const normalized = searchText.trim().toLocaleLowerCase();
	if (!normalized) return properties;
	return properties.filter(property => {
		const edited = editedValues.get(property.name) ?? property.effectiveValue;
		return property.name.toLocaleLowerCase().includes(normalized)
			|| edited.toLocaleLowerCase().includes(normalized)
			|| property.themeValue.toLocaleLowerCase().includes(normalized)
			|| property.computedValue.toLocaleLowerCase().includes(normalized);
	});
}

function buildOverridesFromEdits(model: ThemePropertyModel, editedValues: Map<string, string>): Record<string, string> {
	const overrides: Record<string, string> = {};
	for (const property of model.properties) {
		const edited = (editedValues.get(property.name) ?? "").trim();
		const themeValue = property.themeValue.trim();
		if (!edited) continue;
		if (edited === themeValue) continue;
		overrides[property.name] = edited;
	}
	return overrides;
}

function orderPropertiesBySticky(properties: ThemePropertyView[], stickyOrder: string[]): ThemePropertyView[] {
	if (!stickyOrder.length || !properties.length) return properties;

	const propertyByName = new Map<string, ThemePropertyView>();
	for (const property of properties) {
		propertyByName.set(property.name, property);
	}

	const ordered: ThemePropertyView[] = [];
	for (const stickyName of stickyOrder) {
		const stickyProperty = propertyByName.get(stickyName);
		if (!stickyProperty) continue;
		ordered.push(stickyProperty);
		propertyByName.delete(stickyName);
	}

	for (const property of properties) {
		if (!propertyByName.has(property.name)) continue;
		ordered.push(property);
	}

	return ordered;
}

function formatVersionLabel(version: ThemeVersionMeta): string {
	return `${version.label} (${formatDate(version.createdAt)})`;
}

function formatDate(isoTime: string): string {
	const date = new Date(isoTime);
	if (Number.isNaN(date.getTime())) return isoTime;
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
