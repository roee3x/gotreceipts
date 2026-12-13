using System.Collections;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace Sample.Tests
{
    public class GreeterTests
    {
        [UnityTest]
        public IEnumerator AGreeterHasItsLineAfterTheFirstFrame()
        {
            Greeter greeter = new GameObject("Greeter").AddComponent<Greeter>();
            greeter.who = "Ada";

            yield return null;

            Assert.AreEqual("Hello, Ada.", greeter.Line);
        }
    }
}
