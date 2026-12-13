namespace Sample
{
    /// <summary>Makes the line that greets somebody.</summary>
    public static class Greeting
    {
        /// <summary>
        /// The greeting for one name. Spaces around the name are left out,
        /// and an empty name greets everybody.
        /// </summary>
        public static string For(string name)
        {
            string who = (name ?? string.Empty).Trim();
            return who.Length == 0 ? "Hello, everybody." : "Hello, " + who + ".";
        }
    }
}
