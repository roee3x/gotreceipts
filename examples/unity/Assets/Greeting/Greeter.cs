using UnityEngine;

namespace Sample
{
    /// <summary>A component that has the greeting for its name once the scene has started.</summary>
    public class Greeter : MonoBehaviour
    {
        /// <summary>The name to greet. Empty greets everybody.</summary>
        public string who = "";

        /// <summary>The greeting. Empty until the first frame.</summary>
        public string Line { get; private set; } = "";

        private void Start()
        {
            Line = Greeting.For(who);
        }
    }
}
