using UnrealBuildTool;

public class AssetCleanUIEditor : ModuleRules
{
	public AssetCleanUIEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"AssetCleanUIRuntime",
			"UMG",
			"UMGEditor",
			"Slate",
			"SlateCore",
		});

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"UnrealEd",
			"SlateNullRenderer",
			"AssetTools",
			"AssetRegistry",
			"BlueprintGraph",
			"Kismet",
			"KismetCompiler",
			"ToolMenus",
			"WorkspaceMenuStructure",
			"DesktopPlatform",
			"InputCore",
			"Projects",
			"Json",
			"JsonUtilities",
			"Sockets",
			"Networking",
			"ImageWrapper",
			"ApplicationCore",
		});
	}
}
