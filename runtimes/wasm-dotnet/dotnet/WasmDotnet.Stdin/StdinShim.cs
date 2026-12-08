using System.IO;

namespace WasmDotnet.Compiler;

public static class StdinShim
{
    private static TextReader? reader;

    public static TextReader In => reader ?? TextReader.Null;

    public static void Set(string? input)
    {
        SetReader(input is null ? null : new StringReader(input));
    }

    public static void SetReader(TextReader? next)
    {
        reader?.Dispose();
        reader = next;
    }

    public static string? ReadLine() => reader?.ReadLine();
}
