using NUnit.Framework;

namespace Sample.Tests
{
    public class GreetingTests
    {
        [Test]
        public void ANameIsGreeted()
        {
            Assert.AreEqual("Hello, Ada.", Greeting.For("Ada"));
        }

        [Test]
        public void SpacesAroundANameAreLeftOut()
        {
            Assert.AreEqual("Hello, Ada.", Greeting.For("  Ada  "));
        }

        [Test]
        public void NoNameGreetsEverybody()
        {
            Assert.AreEqual("Hello, everybody.", Greeting.For(""));
            Assert.AreEqual("Hello, everybody.", Greeting.For(null));
        }
    }
}
