#include "../Source/AssetCleanUIEditor/Public/AssetCleanCoreMath.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>

#define AC_CHECK(cond, msg)                                                                  \
	do                                                                                       \
	{                                                                                        \
		if (!(cond))                                                                         \
		{                                                                                    \
			std::cerr << "FAIL [" << __LINE__ << "]: " << (msg) << std::endl;                \
			return 1;                                                                        \
		}                                                                                    \
	} while (0)

int main()
{
	using namespace AssetCleanCore;

	// 1. SHA-256 bit-for-bit vector check matching Studio hash.ts
	AC_CHECK(
		Sha256Hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		"SHA-256('abc') mismatch");

	// 2. Deterministic project identity & MCP port range [20000, 29999]
	const std::string Id1 = ComputeProjectIdentity("D:\\Work\\MyUeProj\\", true);
	const std::string Id2 = ComputeProjectIdentity("d:/work/myueproj", true);
	AC_CHECK(Id1.size() == 24, "Identity length must be 24");
	AC_CHECK(Id1 == Id2, "Normalized Windows paths must yield identical identity");
	const int Port = ComputeMcpPort(Id1);
	AC_CHECK(Port >= 20000 && Port < 30000, "MCP port must be in [20000, 29999]");

	// 3. sRGB <-> LinearColor round-trip
	const FLinearColorData Gold = ParseHexColorLinear("#ffdd88");
	AC_CHECK(Gold.R > 0.99 && Gold.G > 0.70 && Gold.G < 0.75 && Gold.B > 0.23 && Gold.B < 0.27 && Gold.A == 1.0, "Gold linear color");
	AC_CHECK(LinearColorToHex(Gold) == "#ffdd88", "Gold round-trip hex");

	const FLinearColorData Semi = ParseHexColorLinear("#33669980");
	AC_CHECK(LinearColorToHex(Semi) == "#33669980", "Alpha hex round-trip");

	// 4. 9-slice pixel <-> UE Slate normalized FMargin round-trip
	const FPixelSlice Slice{ 10, 12, 14, 16 };
	const FNormalizedMargin NM = NormalizeNineSliceMargin(Slice, 100, 60);
	AC_CHECK(std::fabs(NM.Left - 0.10) < 1e-6, "Normalized left");
	AC_CHECK(std::fabs(NM.Top - 0.20) < 1e-6, "Normalized top");
	AC_CHECK(std::fabs(NM.Right - 0.14) < 1e-6, "Normalized right");
	AC_CHECK(std::fabs(NM.Bottom - (16.0 / 60.0)) < 1e-6, "Normalized bottom");

	const FPixelSlice Restored = DenormalizeNineSliceMargin(NM, 100, 60);
	AC_CHECK(Restored.Left == 10 && Restored.Top == 12 && Restored.Right == 14 && Restored.Bottom == 16, "Restored 9-slice pixels");

	// Overflow guard
	const FNormalizedMargin Clamped = NormalizeNineSliceMargin(FPixelSlice{ 80, 50, 80, 50 }, 100, 60);
	AC_CHECK(Clamped.Left + Clamped.Right < 0.99 && Clamped.Top + Clamped.Bottom < 0.99, "Clamped normalized margin sum < 0.99");

	// 5. Safe UE identifier generation
	AC_CHECK(MakeSafeUnrealIdentifier("sp_panel.png", "T", "a1") == "T_sp_panel", "ASCII texture name");
	AC_CHECK(MakeSafeUnrealIdentifier("WBP_Lobby", "WBP", "p1") == "WBP_Lobby", "Preserve existing prefix");
	const std::string CjkId = MakeSafeUnrealIdentifier("\xE7\xAD\xBE\xE5\x88\xB0\xE5\xBC\xB9\xE7\xAA\x97", "WBP", "wbp:signin");
	AC_CHECK(CjkId.rfind("WBP_", 0) == 0 && CjkId.size() == 12, "CJK fallback deterministic hash name");

	// 6. HTTP parser & MCP security route decisions
	const std::string RawReq =
		"POST /mcp/project/" + Id1 + "/ HTTP/1.1\r\n"
		"Host: 127.0.0.1\r\n"
		"Content-Type: application/json\r\n"
		"Content-Length: 15\r\n\r\n"
		"{\"method\":\"x\"} ";
	const FHttpParsedRequest Parsed = ParseHttpRequestFrame(RawReq);
	AC_CHECK(Parsed.bValid && Parsed.Method == "POST" && Parsed.Path == "/mcp/project/" + Id1 + "/", "HTTP parse");
	AC_CHECK(Parsed.HeadersLower.at("content-length") == "15", "HTTP header lowercase");

	// Origin rejection -> 403
	const FMcpRouteDecision Forbidden = EvaluateMcpRoute("POST", "/mcp/project/" + Id1 + "/", "https://evil.example", Id1);
	AC_CHECK(Forbidden.Kind == EMcpRouteKind::ForbiddenOrigin && Forbidden.HttpStatus == 403, "Origin must return 403");

	// DNS Rebinding Host rejection -> 403, loopback Host -> 200
	const FMcpRouteDecision RebindHost = EvaluateMcpRoute("GET", "/tools", "", Id1, "rebind.attacker.test:" + std::to_string(Port), Port);
	AC_CHECK(RebindHost.Kind == EMcpRouteKind::ForbiddenHost && RebindHost.HttpStatus == 403, "Foreign Host header must return 403");
	const FMcpRouteDecision WrongPortHost = EvaluateMcpRoute("GET", "/tools", "", Id1, "127.0.0.1:9999", Port);
	AC_CHECK(WrongPortHost.Kind == EMcpRouteKind::ForbiddenHost && WrongPortHost.HttpStatus == 403, "Wrong port in Host header must return 403");
	const FMcpRouteDecision GoodLoopbackHost = EvaluateMcpRoute("GET", "/tools", "", Id1, "127.0.0.1:" + std::to_string(Port), Port);
	AC_CHECK(GoodLoopbackHost.Kind == EMcpRouteKind::Tools && GoodLoopbackHost.HttpStatus == 200, "Loopback Host header must pass");

	// GET on RPC -> 405
	const FMcpRouteDecision NoSse = EvaluateMcpRoute("GET", "/mcp/project/" + Id1 + "/", "", Id1);
	AC_CHECK(NoSse.Kind == EMcpRouteKind::MethodNotAllowedSse && NoSse.HttpStatus == 405, "GET RPC must return 405");

	// Wrong project identity -> 409
	const FMcpRouteDecision Mismatch = EvaluateMcpRoute("POST", "/mcp/project/000000000000000000000000/", "", Id1);
	AC_CHECK(Mismatch.Kind == EMcpRouteKind::ProjectMismatch && Mismatch.HttpStatus == 409, "Wrong project must return 409");

	// Unknown path -> 404
	const FMcpRouteDecision NotFound = EvaluateMcpRoute("GET", "/unknown", "", Id1);
	AC_CHECK(NotFound.Kind == EMcpRouteKind::NotFound && NotFound.HttpStatus == 404, "Unknown path must return 404");

	// Scoped POST RPC -> 200
	const FMcpRouteDecision OkRpc = EvaluateMcpRoute("POST", "/mcp/project/" + Id1 + "/", "", Id1);
	AC_CHECK(OkRpc.Kind == EMcpRouteKind::Rpc && OkRpc.HttpStatus == 200 && OkRpc.bScoped, "Scoped POST RPC");

	// Scoped GET health -> 200
	const FMcpRouteDecision OkHealth = EvaluateMcpRoute("GET", "/mcp/project/" + Id1 + "/health", "", Id1);
	AC_CHECK(OkHealth.Kind == EMcpRouteKind::Health && OkHealth.HttpStatus == 200 && OkHealth.bScoped, "Scoped GET health");

	std::cout << "ALL_CPP_CORE_TESTS_PASSED" << std::endl;
	return 0;
}
